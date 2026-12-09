//! A CS2 assembler and disassembler for clientscripts (index 12), in the layout the client's
//! `parseScriptFromBytes` reads. Instructions are `[op, operand]`: `op` is a name (a core op in
//! [`NAMES`] or a command from the client VM's opcode table, `cs2_opcodes.json`) or
//! an opcode number. A bare string in `code` is a label; a jump or a switch case may name one
//! instead of giving a relative instruction count. The assembler checks labels, jump and switch
//! targets, switch tables, local indexes, that every opcode is one the client runs, and the
//! int, object and long stacks: no op pops more than is there, and every path into an
//! instruction arrives with the same depths. Command stack effects come from `cs2_stack.json`,
//! measured from the client's handlers (`apps/client/rs/cs2/StackEffects.ts`); after an op it
//! cannot know (invoke, a variable argument list) the check stops on that path.

use std::collections::BTreeMap;
use std::io;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::build::Buf;
use crate::invalid;

/// Core op names (opcodes below 100); commands come from the client's table.
pub const NAMES: [(&str, u16); 42] = [
    ("iconst", 0),
    ("get_varp", 1),
    ("set_varp", 2),
    ("sconst", 3),
    ("jump", 6),
    ("if_icmpne", 7),
    ("if_icmpeq", 8),
    ("if_icmplt", 9),
    ("if_icmpgt", 10),
    ("return", 21),
    ("get_varbit", 25),
    ("set_varbit", 27),
    ("if_icmple", 31),
    ("if_icmpge", 32),
    ("iload", 33),
    ("istore", 34),
    ("oload", 35),
    ("ostore", 36),
    ("join_string", 37),
    ("pop_int", 38),
    ("pop_object", 39),
    ("invoke", 40),
    ("get_varc_int", 42),
    ("set_varc_int", 43),
    ("define_array", 44),
    ("get_array_int", 45),
    ("set_array_int", 46),
    ("get_varc_string", 49),
    ("set_varc_string", 50),
    ("switch", 60),
    ("lconst", 61),
    ("pop_long", 62),
    ("push_null", 63),
    ("lload", 66),
    ("lstore", 67),
    ("if_lcmpne", 68),
    ("if_lcmpeq", 69),
    ("if_lcmplt", 70),
    ("if_lcmpgt", 71),
    ("if_lcmple", 72),
    ("if_lcmpge", 73),
    ("get_varclansetting", 74),
];

const SCONST: u16 = 3;
const JUMP: u16 = 6;
const RETURN: u16 = 21;
const SWITCH: u16 = 60;
const LCONST: u16 = 61;
/// Ops below 100 whose operand is a byte, not an int.
const BYTE_OPS: [u16; 5] = [21, 38, 39, 62, 63];
/// Ops whose operand is a relative jump.
const BRANCHES: [u16; 13] = [6, 7, 8, 9, 10, 31, 32, 68, 69, 70, 71, 72, 73];
/// (op, local kind): 0 int, 1 object, 2 long.
const LOCAL_OPS: [(u16, usize); 6] = [(33, 0), (34, 0), (35, 1), (36, 1), (66, 2), (67, 2)];

/// Per command, `[int pops, int pushes, object pops, object pushes]` from the client's handlers.
fn stack_table() -> &'static BTreeMap<u16, [u16; 4]> {
    static TABLE: OnceLock<BTreeMap<u16, [u16; 4]>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let raw: BTreeMap<String, [u16; 4]> =
            serde_json::from_str(include_str!("cs2_stack.json")).expect("cs2_stack.json");
        (raw.into_iter())
            .map(|(k, v)| (k.parse().expect("cs2_stack.json key"), v))
            .collect()
    })
}

/// Pops and pushes per stack: int, object, long.
type Effect = [(u16, u16); 3];

/// An op's stack effect, `None` when it depends on more than the script (invoke) or on
/// values the assembler cannot see. `arrays` is each array local's kind, when every
/// `define_array` agrees (true for int).
fn effect(code: u16, operand: &Operand, arrays: &BTreeMap<i64, bool>) -> Option<Effect> {
    let n = |v: &Operand| match v {
        &Operand::Int(v) => u16::try_from(v).ok(),
        Operand::Str(_) => None,
    };
    let array = || {
        arrays.get(&match operand {
            &Operand::Int(v) => v,
            Operand::Str(_) => -1,
        })
    };
    let (i, o, l) = ((0, 0), (0, 0), (0, 0));
    Some(match code {
        RETURN => [i, o, l],
        33 => [(0, 1), o, l],
        34 => [(1, 0), o, l],
        35 => [i, (0, 1), l],
        36 => [i, (1, 0), l],
        37 => [i, (n(operand)?, 1), l],
        44 | SWITCH => [(1, 0), o, l],
        45 => match array()? {
            true => [(1, 1), o, l],
            false => [(1, 0), (0, 1), l],
        },
        46 => match array()? {
            true => [(2, 0), o, l],
            false => [(1, 0), (1, 0), l],
        },
        LCONST | 66 => [i, o, (0, 1)],
        62 | 67 => [i, o, (1, 0)],
        68..=73 => [i, o, (2, 0)],
        _ => {
            let &[ip, iu, op, ou] = stack_table().get(&code)?;
            [(ip, iu), (op, ou), l]
        }
    })
}

/// Walks every path from the first instruction: no op pops what is not there, and paths
/// meeting at an instruction carry the same depths. `next` gives each instruction's
/// successors.
fn check_stack(ops: &[(u16, &Operand)], next: impl Fn(usize) -> Vec<usize>) -> io::Result<()> {
    let mut arrays: BTreeMap<i64, Option<bool>> = BTreeMap::new();
    for &(code, operand) in ops {
        if let (44, &Operand::Int(v)) = (code, operand) {
            let kind = Some(v & 0xffff != 115);
            let e = arrays.entry(v >> 16).or_insert(kind);
            if *e != kind {
                *e = None;
            }
        }
    }
    let arrays = (arrays.into_iter())
        .filter_map(|(k, v)| Some((k, v?)))
        .collect();
    // Depths on entry: `Some(None)` once an unknown op reached it.
    let mut at: Vec<Option<Option<[u32; 3]>>> = vec![None; ops.len()];
    at[0] = Some(Some([0; 3]));
    let mut work = vec![0];
    while let Some(pc) = work.pop() {
        let (code, operand) = ops[pc];
        let after = match (at[pc].flatten(), effect(code, operand, &arrays)) {
            (Some(mut d), Some(e)) => {
                for (k, &(pop, push)) in e.iter().enumerate() {
                    let have = d[k];
                    if have < u32::from(pop) {
                        let what = ["int", "object", "long"][k];
                        return Err(invalid(format!(
                            "cs2: instruction {pc} (op {code}) pops {pop} {what}s with {have} on the stack"
                        )));
                    }
                    d[k] = have - u32::from(pop) + u32::from(push);
                }
                Some(d)
            }
            _ => None,
        };
        for to in next(pc) {
            match at[to] {
                None => {
                    at[to] = Some(after);
                    work.push(to);
                }
                Some(Some(had)) if after.is_some_and(|a| a != had) => {
                    return Err(invalid(format!(
                        "cs2: instruction {to} is reached with stack depths {had:?} and {:?}",
                        after.unwrap()
                    )));
                }
                Some(Some(_)) if after.is_none() => {
                    at[to] = Some(None);
                    work.push(to);
                }
                _ => {}
            }
        }
    }
    Ok(())
}

/// The command opcodes as (lowercase name, op), the VM's `Opcodes` members in source order;
/// the first name of an op is its disassembly name. `apps/client/tests/cs2-opcodes.test.ts`
/// keeps the file equal to the client's enum.
fn client_table() -> &'static [(String, u16)] {
    static TABLE: OnceLock<Vec<(String, u16)>> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("cs2_opcodes.json")).expect("cs2_opcodes.json")
    })
}

fn code_of(name: &str) -> Option<u16> {
    let core = NAMES.iter().find(|(n, _)| *n == name).map(|&(_, c)| c);
    core.or_else(|| {
        client_table()
            .iter()
            .find(|(n, _)| n == name)
            .map(|&(_, c)| c)
    })
}

fn name_of(code: u16) -> Option<&'static str> {
    let core = NAMES.iter().find(|&&(_, c)| c == code).map(|&(n, _)| n);
    core.or_else(|| {
        let t = client_table().iter().find(|&&(_, c)| c == code);
        t.map(|(n, _)| n.as_str())
    })
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Clone)]
#[serde(untagged)]
pub enum Op {
    Code(u16),
    Name(String),
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Clone)]
#[serde(untagged)]
pub enum Operand {
    Int(i64),
    Str(String),
}

/// One `code` entry: an instruction, or a label naming the next one.
#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Clone)]
#[serde(untagged)]
pub enum Line {
    Op(Op, Operand),
    Label(String),
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Script {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub int_args: u16,
    #[serde(default)]
    pub obj_args: u16,
    #[serde(default)]
    pub long_args: u16,
    #[serde(default)]
    pub int_locals: u16,
    #[serde(default)]
    pub obj_locals: u16,
    #[serde(default)]
    pub long_locals: u16,
    /// Per switch table, `[key, jump]` pairs in order; a jump may be a label.
    #[serde(default)]
    pub switches: Vec<Vec<(i32, Operand)>>,
    pub code: Vec<Line>,
}

fn opcode(op: &Op, client_ops: bool) -> io::Result<u16> {
    let code = match op {
        Op::Code(c) => *c,
        Op::Name(n) => code_of(n).ok_or_else(|| invalid(format!("cs2: unknown op {n:?}")))?,
    };
    if client_ops && name_of(code).is_none() {
        return Err(invalid(format!(
            "cs2: op {code} is not in the client's opcode table"
        )));
    }
    Ok(code)
}

/// A jump operand as a relative count from the instruction after `at`, checked in range.
fn jump(labels: &BTreeMap<&str, usize>, n: usize, at: usize, to: &Operand) -> io::Result<i32> {
    let target = match to {
        Operand::Str(l) => *labels
            .get(l.as_str())
            .ok_or_else(|| invalid(format!("cs2: no label {l:?}")))?,
        &Operand::Int(v) => usize::try_from(at as i64 + 1 + v).unwrap_or(usize::MAX),
    };
    if target >= n {
        return Err(invalid(format!(
            "cs2: instruction {at} jumps to {to:?}, outside the script"
        )));
    }
    Ok(target as i32 - at as i32 - 1)
}

/// Assembles an authored script; every opcode must be one the client runs.
pub fn assemble(s: &Script) -> io::Result<Vec<u8>> {
    assemble_ops(s, true)
}

/// [`assemble`] for a script from an existing cache, which may use opcodes the client does
/// not implement yet.
pub fn reassemble(s: &Script) -> io::Result<Vec<u8>> {
    assemble_ops(s, false)
}

fn assemble_ops(s: &Script, client_ops: bool) -> io::Result<Vec<u8>> {
    let mut labels = BTreeMap::new();
    let mut ops = Vec::new();
    for line in &s.code {
        match line {
            Line::Label(l) => {
                if labels.insert(l.as_str(), ops.len()).is_some() {
                    return Err(invalid(format!("cs2: label {l:?} twice")));
                }
            }
            Line::Op(op, operand) => ops.push((opcode(op, client_ops)?, operand)),
        }
    }
    let n = ops.len();
    if !matches!(ops.last(), Some((RETURN | JUMP, _))) {
        return Err(invalid("cs2: the last instruction must return or jump"));
    }
    let locals = [s.int_locals, s.obj_locals, s.long_locals];
    // Each switch table resolves against the first switch that uses it.
    let mut switch_at = vec![None; s.switches.len()];
    for (at, &(code, operand)) in ops.iter().enumerate() {
        if let (SWITCH, &Operand::Int(t)) = (code, operand) {
            let slot = usize::try_from(t).ok().and_then(|t| switch_at.get_mut(t));
            let slot = slot.ok_or_else(|| invalid(format!("cs2: no switch table {t}")))?;
            slot.get_or_insert(at);
        }
        if let Some(&(_, kind)) = LOCAL_OPS.iter().find(|&&(c, _)| c == code) {
            let ok =
                matches!(operand, &Operand::Int(v) if (0..i64::from(locals[kind])).contains(&v));
            if !ok {
                return Err(invalid(format!(
                    "cs2: instruction {at} uses local {operand:?} of {}",
                    locals[kind]
                )));
            }
        }
    }
    // Switch tables as encoded: `[key, jump]`, each jump relative to the table's first switch.
    let mut tables = Vec::with_capacity(s.switches.len());
    for (table, at) in s.switches.iter().zip(&switch_at) {
        let mut rows = Vec::with_capacity(table.len());
        for (key, to) in table {
            let to = match at {
                Some(at) => jump(&labels, n, *at, to)?,
                None => match to {
                    &Operand::Int(v) => i32::try_from(v).map_err(|_| invalid("cs2: bad jump"))?,
                    Operand::Str(_) => return Err(invalid("cs2: a label in an unused switch")),
                },
            };
            rows.push((*key, to));
        }
        tables.push(rows);
    }
    if client_ops {
        let target = |at: usize, rel: i32| usize::try_from(at as i64 + 1 + i64::from(rel)).ok();
        check_stack(&ops, |at| {
            let (code, operand) = ops[at];
            let mut out = Vec::new();
            if !matches!(code, RETURN | JUMP) {
                out.push(at + 1);
            }
            if BRANCHES.contains(&code) {
                out.extend(
                    jump(&labels, n, at, operand)
                        .ok()
                        .and_then(|r| target(at, r)),
                );
            }
            if let (SWITCH, &Operand::Int(t)) = (code, operand) {
                let rows = usize::try_from(t).ok().and_then(|t| tables.get(t));
                out.extend(
                    rows.into_iter()
                        .flatten()
                        .filter_map(|&(_, r)| target(at, r)),
                );
            }
            out.retain(|&to| to < n);
            out
        })?;
    }
    let mut b = Buf::default();
    match &s.name {
        Some(n) => b.string(n)?,
        None => b.u8(0),
    };
    for (at, &(code, operand)) in ops.iter().enumerate() {
        let bad = || invalid(format!("cs2: op {code} has a bad operand {operand:?}"));
        b.u16(code);
        if BRANCHES.contains(&code) {
            b.i32(jump(&labels, n, at, operand)?);
            continue;
        }
        match (code, operand) {
            (SCONST, Operand::Str(v)) => {
                b.string(v)?;
            }
            (LCONST, &Operand::Int(v)) => {
                b.0.extend(v.to_be_bytes());
            }
            (c, &Operand::Int(v)) if c >= 100 || BYTE_OPS.contains(&c) => {
                b.u8(u8::try_from(v).map_err(|_| bad())?);
            }
            (_, &Operand::Int(v)) => {
                b.i32(i32::try_from(v).map_err(|_| bad())?);
            }
            _ => return Err(bad()),
        }
    }
    let n = i32::try_from(n).map_err(|_| invalid("cs2: script too long"))?;
    b.i32(n)
        .u16(s.int_locals)
        .u16(s.obj_locals)
        .u16(s.long_locals);
    b.u16(s.int_args).u16(s.obj_args).u16(s.long_args);
    let start = b.0.len();
    b.u8(u8::try_from(s.switches.len()).map_err(|_| invalid("cs2: more than 255 switches"))?);
    for rows in &tables {
        b.u16(u16::try_from(rows.len()).map_err(|_| invalid("cs2: switch too large"))?);
        for &(key, to) in rows {
            b.i32(key).i32(to);
        }
    }
    let len = b.0.len() - start;
    b.u16(u16::try_from(len).map_err(|_| invalid("cs2: switches too large"))?);
    Ok(b.0)
}

/// The inverse of [`assemble`]: ops come back by name where one is known, jumps as counts.
pub fn disassemble(data: &[u8]) -> io::Result<Script> {
    let bad = || invalid("cs2: truncated script");
    let at = |pos: usize, n: usize| data.get(pos..pos + n).ok_or_else(bad);
    let u16_at = |pos| at(pos, 2).map(|b| u16::from_be_bytes([b[0], b[1]]));
    let i32_at = |pos| at(pos, 4).map(|b| i32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let switch_len = usize::from(u16_at(data.len().checked_sub(2).ok_or_else(bad)?)?);
    let end = data
        .len()
        .checked_sub(2 + switch_len + 16)
        .ok_or_else(bad)?;
    let n = usize::try_from(i32_at(end)?).map_err(|_| bad())?;
    let h = |i: usize| u16_at(end + 4 + 2 * i);
    let mut pos = end + 16;
    let tables = at(pos, 1)?[0];
    pos += 1;
    let mut switches = Vec::new();
    for _ in 0..tables {
        let count = u16_at(pos)?;
        pos += 2;
        let mut table = Vec::new();
        for _ in 0..count {
            table.push((i32_at(pos)?, Operand::Int(i64::from(i32_at(pos + 4)?))));
            pos += 8;
        }
        switches.push(table);
    }
    let string = |pos: &mut usize| -> io::Result<String> {
        let len = data
            .get(*pos..end)
            .ok_or_else(bad)?
            .iter()
            .position(|&c| c == 0)
            .ok_or_else(bad)?;
        let s = data[*pos..*pos + len]
            .iter()
            .map(|&c| char::from(c))
            .collect();
        *pos += len + 1;
        Ok(s)
    };
    let mut pos = 0;
    let name = if data.first() == Some(&0) {
        pos = 1;
        None
    } else {
        Some(string(&mut pos)?)
    };
    let mut code = Vec::with_capacity(n);
    while pos < end {
        let c = u16_at(pos)?;
        pos += 2;
        let operand = match c {
            SCONST => Operand::Str(string(&mut pos)?),
            LCONST => {
                let v = i64::from_be_bytes(at(pos, 8)?.try_into().map_err(|_| bad())?);
                pos += 8;
                Operand::Int(v)
            }
            c if c >= 100 || BYTE_OPS.contains(&c) => {
                pos += 1;
                Operand::Int(i64::from(at(pos - 1, 1)?[0]))
            }
            _ => {
                pos += 4;
                Operand::Int(i64::from(i32_at(pos - 4)?))
            }
        };
        let op = name_of(c).map_or(Op::Code(c), |name| Op::Name(name.into()));
        code.push(Line::Op(op, operand));
    }
    if code.len() != n {
        return Err(invalid(format!("cs2: {} ops, header says {n}", code.len())));
    }
    Ok(Script {
        name,
        int_locals: h(0)?,
        obj_locals: h(1)?,
        long_locals: h(2)?,
        int_args: h(3)?,
        obj_args: h(4)?,
        long_args: h(5)?,
        switches,
        code,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(json: &str) -> Script {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn labels_and_command_names_assemble_to_counts_and_codes() {
        // Counts arg 0 down to 0, then answers by switch.
        let s = script(
            r#"{ "int_args": 1, "int_locals": 1, "switches": [[[0, "zero"]]], "code": [
                "top", ["iload", 0], ["iconst", 0], ["if_icmple", "done"],
                ["iload", 0], ["iconst", 1], ["sub", 0], ["istore", 0], ["jump", "top"],
                "done", ["iload", 0], ["switch", 0], ["iconst", 1], ["return", 1],
                "zero", ["iconst", 0], ["return", 1] ] }"#,
        );
        let back = disassemble(&assemble(&s).unwrap()).unwrap();
        let ops: Vec<_> = back
            .code
            .iter()
            .map(|l| match l {
                Line::Op(Op::Name(n), Operand::Int(v)) => (n.as_str(), *v),
                l => panic!("{l:?}"),
            })
            .collect();
        assert_eq!(ops[2], ("if_icmple", 5), "to done");
        assert_eq!(ops[7], ("jump", -8), "back to top");
        assert_eq!(ops[5], ("sub", 0), "a command by its client name");
        assert_eq!(back.switches, [vec![(0, Operand::Int(2))]], "to zero");
    }

    #[test]
    fn bad_scripts_are_refused() {
        let err = |json: &str| assemble(&script(json)).unwrap_err().to_string();
        let ret = r#"["return", 0]"#;
        let cases = [
            (
                format!(r#"{{ "code": [["jump", "nowhere"], {ret}] }}"#),
                "no label",
            ),
            (format!(r#"{{ "code": ["a", "a", {ret}] }}"#), "twice"),
            (
                format!(r#"{{ "code": [["jump", 5], {ret}] }}"#),
                "outside the script",
            ),
            (format!(r#"{{ "code": [["iload", 0], {ret}] }}"#), "local"),
            (
                format!(r#"{{ "code": [["switch", 0], {ret}] }}"#),
                "no switch table",
            ),
            (
                format!(r#"{{ "code": [[9999, 0], {ret}] }}"#),
                "opcode table",
            ),
            (
                format!(r#"{{ "code": [["no_such_op", 0], {ret}] }}"#),
                "unknown op",
            ),
            (r#"{ "code": [["iconst", 1]] }"#.into(), "must return"),
            (
                format!(r#"{{ "int_locals": 1, "code": [["istore", 0], {ret}] }}"#),
                "pops 1 ints with 0",
            ),
            (
                format!(r#"{{ "code": [["sconst", "a"], ["add", 0], {ret}] }}"#),
                "pops 2 ints with 0",
            ),
            (
                format!(
                    r#"{{ "code": [["iconst", 1], ["iconst", 1], ["if_icmpeq", "a"],
                    ["iconst", 5], "a", {ret}] }}"#
                ),
                "reached with stack depths",
            ),
        ];
        for (json, want) in cases {
            let e = err(&json);
            assert!(e.contains(want), "{json}: {e}");
        }
    }
}
