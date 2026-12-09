//! Generates the wire codecs from `src/wire.rs`: `Wire` impls into `$OUT_DIR/wire_codec.rs`
//! and the TypeScript types and codecs into `packages/protocol/wire.ts` (rewritten when it
//! differs). The TypeScript decoders produce the serde JSON shape of each type.

use std::fmt::Write as _;
use std::path::PathBuf;

use syn::{Attribute, Fields, GenericArgument, Item, LitStr, PathArguments, Type};

enum Ty {
    Bool,
    U8,
    Uint,
    Sint,
    Str,
    Bytes,
    List(Box<Ty>),
    Opt(Box<Ty>),
    Map(Box<Ty>, Box<Ty>),
    Named(String),
}

struct Field {
    rust: String,
    json: String,
    ty: Ty,
}

enum Shape {
    Unit,
    Newtype(Ty),
    Struct(Vec<Field>),
}

struct Variant {
    rust: String,
    json: String,
    shape: Shape,
}

enum Repr {
    External,
    Internal(String),
    Adjacent(String, String),
    Untagged,
}

enum Def {
    Struct(String, Vec<Field>),
    Enum(String, Repr, Vec<Variant>),
}

#[derive(Default)]
struct Serde {
    rename: Option<String>,
    rename_all: Option<String>,
    rename_all_fields: Option<String>,
    tag: Option<String>,
    content: Option<String>,
    untagged: bool,
    flatten: bool,
}

fn serde_attrs(attrs: &[Attribute]) -> Serde {
    let mut s = Serde::default();
    for a in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        a.parse_nested_meta(|m| {
            let key = m
                .path
                .get_ident()
                .map(|i| i.to_string())
                .unwrap_or_default();
            let value = if m.input.peek(syn::Token![=]) {
                let v = m.value()?;
                if v.peek(LitStr) {
                    Some(v.parse::<LitStr>()?.value())
                } else {
                    v.parse::<syn::Expr>()?;
                    None
                }
            } else {
                None
            };
            match key.as_str() {
                "rename" => s.rename = value,
                "rename_all" => s.rename_all = value,
                "rename_all_fields" => s.rename_all_fields = value,
                "tag" => s.tag = value,
                "content" => s.content = value,
                "untagged" => s.untagged = true,
                "flatten" => s.flatten = true,
                _ => {}
            }
            Ok(())
        })
        .expect("serde attribute");
    }
    s
}

fn camel(s: &str) -> String {
    let mut out = String::new();
    let mut up = false;
    for c in s.chars() {
        if c == '_' {
            up = true;
        } else if up {
            out.extend(c.to_uppercase());
            up = false;
        } else {
            out.push(c);
        }
    }
    out
}

fn snake(s: &str) -> String {
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if c.is_uppercase() {
            if i > 0 {
                out.push('_');
            }
            out.extend(c.to_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

fn rename(name: &str, rule: Option<&str>, field: bool) -> String {
    match (rule, field) {
        (None, _) => name.to_string(),
        (Some("camelCase"), true) => camel(name),
        (Some("snake_case"), true) => name.to_string(),
        (Some("snake_case"), false) => snake(name),
        (Some("camelCase"), false) => {
            let mut c = name.chars();
            c.next()
                .map(|f| f.to_lowercase().chain(c).collect())
                .unwrap_or_default()
        }
        (Some("lowercase"), false) => name.to_lowercase(),
        (Some(r), _) => panic!("unsupported rename_all {r}"),
    }
}

fn args(seg: &syn::PathSegment) -> Vec<&Type> {
    match &seg.arguments {
        PathArguments::AngleBracketed(a) => a
            .args
            .iter()
            .filter_map(|g| match g {
                GenericArgument::Type(t) => Some(t),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn ty(t: &Type) -> Ty {
    let Type::Path(p) = t else {
        panic!("unsupported wire type")
    };
    let seg = p.path.segments.last().expect("type path");
    let a = args(seg);
    match seg.ident.to_string().as_str() {
        "bool" => Ty::Bool,
        "u8" => Ty::U8,
        "u16" | "u32" | "u64" => Ty::Uint,
        "i8" | "i16" | "i32" | "i64" => Ty::Sint,
        "String" => Ty::Str,
        "Box" => ty(a[0]),
        "Vec" => match ty(a[0]) {
            Ty::U8 => Ty::Bytes,
            inner => Ty::List(Box::new(inner)),
        },
        "Option" => Ty::Opt(Box::new(ty(a[0]))),
        "BTreeMap" => Ty::Map(Box::new(ty(a[0])), Box::new(ty(a[1]))),
        other => Ty::Named(other.to_string()),
    }
}

fn fields(f: &syn::FieldsNamed, rule: Option<&str>) -> Vec<Field> {
    f.named
        .iter()
        .map(|f| {
            let rust = f.ident.as_ref().expect("named").to_string();
            let s = serde_attrs(&f.attrs);
            assert!(!s.flatten, "flatten is not supported on the wire");
            Field {
                json: s.rename.unwrap_or_else(|| rename(&rust, rule, true)),
                ty: ty(&f.ty),
                rust,
            }
        })
        .collect()
}

fn parse(src: &str) -> Vec<Def> {
    let file = syn::parse_file(src).expect("wire.rs parses");
    let mut defs = Vec::new();
    for item in file.items {
        match item {
            Item::Struct(s) => {
                let a = serde_attrs(&s.attrs);
                let Fields::Named(f) = &s.fields else {
                    panic!("{}: wire structs have named fields", s.ident)
                };
                defs.push(Def::Struct(
                    s.ident.to_string(),
                    fields(f, a.rename_all.as_deref()),
                ));
            }
            Item::Enum(e) => {
                let a = serde_attrs(&e.attrs);
                let repr = match (a.tag, a.content, a.untagged) {
                    (_, _, true) => Repr::Untagged,
                    (Some(t), Some(c), _) => Repr::Adjacent(t, c),
                    (Some(t), None, _) => Repr::Internal(t),
                    _ => Repr::External,
                };
                let variants = e
                    .variants
                    .iter()
                    .map(|v| {
                        let rust = v.ident.to_string();
                        let vs = serde_attrs(&v.attrs);
                        let rule = vs.rename_all.as_deref().or(a.rename_all_fields.as_deref());
                        let shape = match &v.fields {
                            Fields::Unit => Shape::Unit,
                            Fields::Named(f) => Shape::Struct(fields(f, rule)),
                            Fields::Unnamed(f) if f.unnamed.len() == 1 => {
                                Shape::Newtype(ty(&f.unnamed[0].ty))
                            }
                            Fields::Unnamed(_) => panic!("{rust}: one tuple field at most"),
                        };
                        Variant {
                            json: vs
                                .rename
                                .unwrap_or_else(|| rename(&rust, a.rename_all.as_deref(), false)),
                            rust,
                            shape,
                        }
                    })
                    .collect();
                defs.push(Def::Enum(e.ident.to_string(), repr, variants));
            }
            _ => {}
        }
    }
    defs
}

// ---------------------------------------------------------------- Rust

fn rust(defs: &[Def]) -> String {
    let mut o = String::from("// Generated by build.rs from src/wire.rs.\n");
    for d in defs {
        match d {
            Def::Struct(name, fs) => {
                let put: String = fs
                    .iter()
                    .map(|f| format!("Wire::put(&self.{}, w);", f.rust))
                    .collect();
                let get: String = fs
                    .iter()
                    .map(|f| format!("{}: Wire::get(r)?,", f.rust))
                    .collect();
                writeln!(
                    o,
                    "impl Wire for {name} {{ fn put(&self, w: &mut Vec<u8>) {{ {put} }} \
                     fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {{ Ok(Self {{ {get} }}) }} }}"
                )
                .unwrap();
            }
            Def::Enum(name, _, vs) => {
                let mut put = String::new();
                let mut get = String::new();
                for (i, v) in vs.iter().enumerate() {
                    let r = &v.rust;
                    match &v.shape {
                        Shape::Unit => {
                            write!(put, "Self::{r} => put_tag(w, {i}),").unwrap();
                            write!(get, "{i} => Self::{r},").unwrap();
                        }
                        Shape::Newtype(_) => {
                            write!(
                                put,
                                "Self::{r}(x) => {{ put_tag(w, {i}); Wire::put(x, w); }}"
                            )
                            .unwrap();
                            write!(get, "{i} => Self::{r}(Wire::get(r)?),").unwrap();
                        }
                        Shape::Struct(fs) => {
                            let names: Vec<&str> = fs.iter().map(|f| f.rust.as_str()).collect();
                            let puts: String = names
                                .iter()
                                .map(|n| format!("Wire::put({n}, w);"))
                                .collect();
                            let gets: String = names
                                .iter()
                                .map(|n| format!("{n}: Wire::get(r)?,"))
                                .collect();
                            write!(
                                put,
                                "Self::{r} {{ {} }} => {{ put_tag(w, {i}); {puts} }}",
                                names.join(", ")
                            )
                            .unwrap();
                            write!(get, "{i} => Self::{r} {{ {gets} }},").unwrap();
                        }
                    }
                }
                writeln!(
                    o,
                    "impl Wire for {name} {{ fn put(&self, w: &mut Vec<u8>) {{ match self {{ {put} }} }} \
                     fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {{ Ok(match r.tag()? {{ {get} \
                     _ => return Err(WireError(\"unknown {name} variant\")) }}) }} }}"
                )
                .unwrap();
            }
        }
    }
    o
}

// ---------------------------------------------------------------- TypeScript

fn ts_ty(t: &Ty) -> String {
    match t {
        Ty::Bool => "boolean".into(),
        Ty::U8 | Ty::Uint | Ty::Sint => "number".into(),
        Ty::Str => "string".into(),
        Ty::Bytes => "Uint8Array".into(),
        Ty::List(t) => match **t {
            Ty::Opt(_) => format!("({})[]", ts_ty(t)),
            _ => format!("{}[]", ts_ty(t)),
        },
        Ty::Opt(t) => format!("{} | undefined", ts_ty(t)),
        // An index signature, not Record<>, so a type may contain itself (CustomData).
        Ty::Map(k, v) => format!(
            "{{ [k: {}]: {} }}",
            if matches!(**k, Ty::Str) {
                "string"
            } else {
                "number"
            },
            ts_ty(v)
        ),
        Ty::Named(n) => n.clone(),
    }
}

fn ts_fields(fs: &[Field]) -> String {
    fs.iter()
        .map(|f| match &f.ty {
            Ty::Opt(t) => format!("{}?: {}; ", f.json, ts_ty(t)),
            t => format!("{}: {}; ", f.json, ts_ty(t)),
        })
        .collect()
}

fn dec(t: &Ty) -> String {
    match t {
        Ty::Bool => "r.bool()".into(),
        Ty::U8 => "r.u8()".into(),
        Ty::Uint => "r.uv()".into(),
        Ty::Sint => "r.sv()".into(),
        Ty::Str => "r.str()".into(),
        Ty::Bytes => "r.bytes()".into(),
        Ty::List(t) => format!("r.list(() => {})", dec(t)),
        Ty::Opt(t) => format!("r.opt(() => {})", dec(t)),
        Ty::Map(k, v) => format!("r.map(() => {}, () => {})", dec(k), dec(v)),
        Ty::Named(n) => format!("decode{n}(r)"),
    }
}

fn enc(t: &Ty, e: &str) -> String {
    match t {
        Ty::Bool => format!("w.bool({e})"),
        Ty::U8 => format!("w.u8({e})"),
        Ty::Uint => format!("w.uv({e})"),
        Ty::Sint => format!("w.sv({e})"),
        Ty::Str => format!("w.str({e})"),
        Ty::Bytes => format!("w.bytes({e})"),
        Ty::List(t) => format!("w.list({e}, (x: any) => {})", enc(t, "x")),
        Ty::Opt(t) => format!("w.opt({e}, (x: any) => {})", enc(t, "x")),
        Ty::Map(k, v) => format!(
            "w.map({e}, (k: any) => {}, (x: any) => {})",
            enc(
                k,
                if matches!(**k, Ty::Str) {
                    "k"
                } else {
                    "Number(k)"
                }
            ),
            enc(v, "x")
        ),
        Ty::Named(n) => format!("encode{n}(w, {e})"),
    }
}

fn dec_fields(fs: &[Field]) -> String {
    fs.iter()
        .map(|f| format!("{}: {}, ", f.json, dec(&f.ty)))
        .collect()
}

fn enc_fields(fs: &[Field], v: &str) -> String {
    fs.iter()
        .map(|f| format!("{}; ", enc(&f.ty, &format!("{v}.{}", f.json))))
        .collect()
}

/// The schema's integer and string `const`s, by name, each as a TypeScript literal.
fn consts(src: &str) -> Vec<(String, String)> {
    let lit = |e: &syn::Expr| match e {
        syn::Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Int(i),
            ..
        }) => i.base10_parse::<i64>().ok().map(|v| v.to_string()),
        syn::Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Str(s),
            ..
        }) => Some(format!("{:?}", s.value())),
        _ => None,
    };
    let file = syn::parse_file(src).expect("wire.rs parses");
    (file.items.iter())
        .filter_map(|item| match item {
            Item::Const(c) => {
                let value = match &*c.expr {
                    syn::Expr::Unary(u) if matches!(u.op, syn::UnOp::Neg(_)) => {
                        lit(&u.expr).map(|v| format!("-{v}"))
                    }
                    e => lit(e),
                };
                Some((
                    c.ident.to_string(),
                    value.expect("wire consts are integer or string literals"),
                ))
            }
            _ => None,
        })
        .collect()
}

fn typescript(defs: &[Def], consts: &[(String, String)]) -> String {
    let mut o = String::from(
        "// Generated by engine/kit-protocol/build.rs from engine/kit-protocol/src/wire.rs. Do not edit.\n\
         /* eslint-disable */\n\
         // prettier-ignore\n\
         import { WireReader, WireWriter } from \"./wireRuntime\";\n\n",
    );
    for (name, value) in consts {
        writeln!(o, "export const {name} = {value};").unwrap();
    }
    if !consts.is_empty() {
        o.push('\n');
    }
    for d in defs {
        match d {
            Def::Struct(name, fs) => {
                writeln!(o, "export interface {name} {{ {}}}", ts_fields(fs)).unwrap();
                writeln!(
                    o,
                    "export function decode{name}(r: WireReader): {name} {{ return {{ {}}}; }}",
                    dec_fields(fs)
                )
                .unwrap();
                writeln!(
                    o,
                    "export function encode{name}(w: WireWriter, v: {name}): void {{ {}}}\n",
                    enc_fields(fs, "v")
                )
                .unwrap();
            }
            Def::Enum(name, repr, vs) => {
                let mut types = Vec::new();
                let mut decs = String::new();
                let mut encs = String::new();
                for (i, v) in vs.iter().enumerate() {
                    let j = &v.json;
                    let (t, d, e) = match (repr, &v.shape) {
                        (Repr::External, Shape::Unit) => (
                            format!("\"{j}\""),
                            format!("\"{j}\""),
                            format!("if (v === \"{j}\") {{ w.uv({i}); return; }}"),
                        ),
                        (Repr::External, Shape::Newtype(t)) => (
                            format!("{{ {j}: {} }}", ts_ty(t)),
                            format!("{{ {j}: {} }}", dec(t)),
                            format!(
                                "if (typeof v === \"object\" && \"{j}\" in v) {{ w.uv({i}); {}; return; }}",
                                enc(t, &format!("v.{j}"))
                            ),
                        ),
                        (Repr::External, Shape::Struct(fs)) => (
                            format!("{{ {j}: {{ {}}} }}", ts_fields(fs)),
                            format!("{{ {j}: {{ {}}} }}", dec_fields(fs)),
                            format!(
                                "if (typeof v === \"object\" && \"{j}\" in v) {{ w.uv({i}); {}return; }}",
                                enc_fields(fs, &format!("v.{j}"))
                            ),
                        ),
                        (Repr::Internal(tag), shape) => {
                            let head = format!("{tag}: \"{j}\"");
                            let (t, d, e) = match shape {
                                Shape::Unit => (
                                    format!("{{ {head} }}"),
                                    format!("{{ {head} }}"),
                                    String::new(),
                                ),
                                Shape::Struct(fs) => (
                                    format!("{{ {head}; {}}}", ts_fields(fs)),
                                    format!("{{ {head}, {}}}", dec_fields(fs)),
                                    enc_fields(fs, "v"),
                                ),
                                Shape::Newtype(t) => (
                                    format!("({{ {head} }} & {})", ts_ty(t)),
                                    format!("{{ {head}, ...{} }}", dec(t)),
                                    format!("{}; ", enc(t, "v")),
                                ),
                            };
                            (
                                t,
                                d,
                                format!("if (v.{tag} === \"{j}\") {{ w.uv({i}); {e}return; }}"),
                            )
                        }
                        (Repr::Adjacent(tag, content), shape) => {
                            let head = format!("{tag}: \"{j}\"");
                            let (t, d, e) = match shape {
                                Shape::Unit => (
                                    format!("{{ {head} }}"),
                                    format!("{{ {head} }}"),
                                    String::new(),
                                ),
                                Shape::Struct(fs) => (
                                    format!("{{ {head}; {content}: {{ {}}} }}", ts_fields(fs)),
                                    format!("{{ {head}, {content}: {{ {}}} }}", dec_fields(fs)),
                                    enc_fields(fs, &format!("v.{content}")),
                                ),
                                Shape::Newtype(t) => (
                                    format!("{{ {head}; {content}: {} }}", ts_ty(t)),
                                    format!("{{ {head}, {content}: {} }}", dec(t)),
                                    format!("{}; ", enc(t, &format!("v.{content}"))),
                                ),
                            };
                            (
                                t,
                                d,
                                format!("if (v.{tag} === \"{j}\") {{ w.uv({i}); {e}return; }}"),
                            )
                        }
                        (Repr::Untagged, Shape::Newtype(t)) => {
                            let check = match t {
                                Ty::Bool => "typeof v === \"boolean\"".to_string(),
                                Ty::U8 | Ty::Uint | Ty::Sint => "typeof v === \"number\"".into(),
                                Ty::Str => "typeof v === \"string\"".into(),
                                Ty::List(_) => "Array.isArray(v)".into(),
                                Ty::Bytes => "v instanceof Uint8Array".into(),
                                Ty::Map(..) => "typeof v === \"object\" && v !== null".into(),
                                _ => panic!(
                                    "{name}: untagged variants are primitives, lists or maps"
                                ),
                            };
                            (
                                ts_ty(t),
                                dec(t),
                                format!("if ({check}) {{ w.uv({i}); {}; return; }}", enc(t, "v")),
                            )
                        }
                        (Repr::Untagged, _) => panic!("{name}: untagged variants are newtypes"),
                    };
                    types.push(t);
                    write!(decs, "case {i}: return {d}; ").unwrap();
                    encs.push_str(&e);
                    encs.push(' ');
                }
                writeln!(o, "export type {name} = {};", types.join(" | ")).unwrap();
                writeln!(
                    o,
                    "export function decode{name}(r: WireReader): {name} {{ switch (r.uv()) {{ {decs}default: throw new Error(\"unknown {name} variant\"); }} }}"
                )
                .unwrap();
                writeln!(
                    o,
                    "export function encode{name}(w: WireWriter, v: any): void {{ {encs}throw new Error(\"unencodable {name}\"); }}\n"
                )
                .unwrap();
            }
        }
    }
    o
}

fn main() {
    let dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let schema = dir.join("src/wire.rs");
    println!("cargo:rerun-if-changed={}", schema.display());
    println!("cargo:rerun-if-changed=build.rs");
    let src = std::fs::read_to_string(&schema).unwrap();
    let defs = parse(&src);
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    std::fs::write(out.join("wire_codec.rs"), rust(&defs)).unwrap();
    let ts = typescript(&defs, &consts(&src));
    std::fs::write(out.join("wire.ts"), &ts).unwrap();
    let target = dir.join("../../packages/protocol/wire.ts");
    if std::fs::read_to_string(&target).ok().as_deref() != Some(ts.as_str()) {
        std::fs::write(&target, ts).unwrap();
    }
}
