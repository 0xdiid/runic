//! Wavefront OBJ in, an OSRS model (the footer-only "old" format the client's
//! `ModelData.decodeOld` reads) out. OBJ is y-up in tiles; a vertex `(x, y, z)` becomes
//! `(x, -y, -z) * 128` model units, the inverse of the usual OSRS-to-OBJ exporters, so
//! face winding is kept. Each face takes its colour (and `d` alpha) from its `usemtl`
//! material's `Kd`, its texture from `map_Kd <texture id>.png` mapped by the face's `vt`
//! coordinates, and its draw priority from a `priority` line; faces with no material are
//! grey. A `g` or `o` name ending in a number labels the vertices and faces after it, so a
//! seq's frames can move them. Polygons are fanned into triangles.

use std::collections::BTreeMap;
use std::io;

use crate::build::Buf;
use crate::invalid;

/// Model units per OBJ unit (one tile).
pub(crate) const SCALE: f64 = 128.0;
/// Colour of faces with no material: mid grey.
const GREY: u16 = 64;
/// Texture triangles the old format can index (6 bits of the face texture flag).
const MAX_TEX_TRIANGLES: usize = 64;
/// The face texture flag: bit 1 textured, bits 2-7 the texture triangle.
const TEXTURED: u8 = 2;
/// Priority byte meaning "one priority per face".
const PER_FACE: u8 = 255;

#[derive(Clone, Copy, Default)]
pub(crate) struct Material {
    pub(crate) hsl: Option<u16>,
    /// 0 opaque, 255 invisible.
    pub(crate) alpha: u8,
    /// A cache texture id, from `map_Kd <id>.png`.
    pub(crate) texture: Option<u16>,
    /// Draw order within the model, 0 to 11 (`priority` in the MTL).
    pub(crate) priority: Option<u8>,
}

pub(crate) struct Face {
    pub(crate) v: [usize; 3],
    pub(crate) m: Material,
    /// Texture coordinates per corner (OBJ `vt`, v up).
    pub(crate) uv: Option<[[f64; 2]; 3]>,
    pub(crate) label: Option<u8>,
}

/// The label a group name carries: the name, or its part after the last `_`, as 0 to 255.
pub(crate) fn label_of(name: &str) -> Option<u8> {
    name.rsplit('_').next()?.parse().ok()
}

/// Encode `obj` as a model. `mtl` reads a material library named by `mtllib`.
pub(crate) fn encode(obj: &str, mtl: impl Fn(&str) -> io::Result<String>) -> io::Result<Vec<u8>> {
    let mut materials = BTreeMap::new();
    let mut verts: Vec<([i32; 3], Option<u8>)> = Vec::new();
    let mut uvs: Vec<[f64; 2]> = Vec::new();
    let mut faces: Vec<Face> = Vec::new();
    let mut current = Material::default();
    let mut label = None;
    for (n, line) in obj.lines().enumerate() {
        let bad = |what: &str| invalid(format!("obj line {}: {what}", n + 1));
        let mut it = line.split_whitespace();
        let nums = |it: std::str::SplitWhitespace, k: usize| -> io::Result<Vec<f64>> {
            let c: Vec<f64> = it
                .take(k)
                .map(str::parse)
                .collect::<Result<_, _>>()
                .map_err(|_| bad("bad number"))?;
            if c.len() < k {
                Err(bad("too few numbers"))
            } else {
                Ok(c)
            }
        };
        match it.next() {
            Some("v") => {
                let c = nums(it, 3)?;
                let p = [c[0], -c[1], -c[2]].map(|v| (v * SCALE).round() as i32);
                verts.push((p, label));
            }
            Some("vt") => {
                let c = nums(it, 2)?;
                uvs.push([c[0], c[1]]);
            }
            Some("g" | "o") => label = it.next().and_then(label_of),
            Some("f") => {
                let index = |t: Option<&str>, len: usize| -> io::Result<Option<usize>> {
                    let Some(t) = t.filter(|t| !t.is_empty()) else {
                        return Ok(None);
                    };
                    let i: i64 = t.parse().map_err(|_| bad("bad face index"))?;
                    let i = if i < 0 { len as i64 + i } else { i - 1 };
                    let i = usize::try_from(i).ok().filter(|&i| i < len);
                    i.map(Some).ok_or_else(|| bad("face index out of range"))
                };
                let mut corners = Vec::new();
                for t in it {
                    let mut parts = t.split('/');
                    let v =
                        index(parts.next(), verts.len())?.ok_or_else(|| bad("bad face index"))?;
                    corners.push((v, index(parts.next(), uvs.len())?));
                }
                if corners.len() < 3 {
                    return Err(bad("a face needs 3 vertices"));
                }
                for k in 1..corners.len() - 1 {
                    let c = [corners[0], corners[k], corners[k + 1]];
                    let uv = match c.map(|(_, t)| t) {
                        [Some(a), Some(b), Some(c)] => Some([uvs[a], uvs[b], uvs[c]]),
                        _ => None,
                    };
                    faces.push(Face {
                        v: c.map(|(v, _)| v),
                        m: current,
                        uv,
                        label,
                    });
                }
            }
            Some("mtllib") => {
                materials.extend(parse_mtl(&mtl(it.collect::<Vec<_>>().join(" ").as_str())?)?)
            }
            Some("usemtl") => {
                let name = it.collect::<Vec<_>>().join(" ");
                current = *materials
                    .get(&name)
                    .ok_or_else(|| bad(&format!("unknown material {name:?}")))?;
            }
            _ => {}
        }
    }
    write(verts, &faces)
}

fn parse_mtl(text: &str) -> io::Result<BTreeMap<String, Material>> {
    let mut out = BTreeMap::new();
    let mut name = None;
    for line in text.lines() {
        let mut it = line.split_whitespace();
        let key = it.next();
        let nums: Vec<f64> = it.clone().filter_map(|t| t.parse().ok()).collect();
        match (key, nums.as_slice()) {
            (Some("newmtl"), _) => {
                let n = it.collect::<Vec<_>>().join(" ");
                out.insert(n.clone(), Material::default());
                name = Some(n);
            }
            (Some("Kd"), &[r, g, b, ..]) => {
                entry(&mut out, &name, line)?.hsl = Some(rgb_to_hsl(r, g, b))
            }
            (Some("d"), &[d, ..]) => {
                entry(&mut out, &name, line)?.alpha =
                    ((1.0 - d.clamp(0.0, 1.0)) * 255.0).round() as u8
            }
            (Some("map_Kd"), _) => {
                let file = it.last().unwrap_or_default();
                let stem = file.rsplit(['/', '\\']).next().unwrap_or_default();
                let id = stem.split('.').next().and_then(|s| s.parse().ok());
                let id = id.ok_or_else(|| {
                    invalid(format!("mtl: map_Kd {file:?} is not <texture id>.png"))
                })?;
                entry(&mut out, &name, line)?.texture = Some(id);
            }
            (Some("priority"), &[p, ..]) if (0.0..=11.0).contains(&p) => {
                entry(&mut out, &name, line)?.priority = Some(p as u8)
            }
            (Some("priority"), _) => {
                return Err(invalid(format!("mtl: {line:?}: priority is 0 to 11")));
            }
            _ => {}
        }
    }
    Ok(out)
}

fn entry<'a>(
    out: &'a mut BTreeMap<String, Material>,
    name: &Option<String>,
    line: &str,
) -> io::Result<&'a mut Material> {
    let n = name.as_ref();
    let n = n.ok_or_else(|| invalid(format!("mtl: {line:?} before newmtl")))?;
    Ok(out.get_mut(n).expect("newmtl inserted it"))
}

/// RGB in 0..1 to the client's 16-bit HSL: 6 bits hue, 3 saturation, 7 lightness.
pub(crate) fn rgb_to_hsl(r: f64, g: f64, b: f64) -> u16 {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let l = (max + min) / 2.0;
    let (mut h, mut s) = (0.0, 0.0);
    if max > min {
        let d = max - min;
        s = if l > 0.5 {
            d / (2.0 - max - min)
        } else {
            d / (max + min)
        };
        h = if max == r {
            (g - b) / d + if g < b { 6.0 } else { 0.0 }
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        } / 6.0;
    }
    let q = |v: f64, n: f64| (v * n).floor().clamp(0.0, n - 1.0) as u16;
    q(h, 64.0) << 10 | q(s, 8.0) << 7 | q(l, 128.0)
}

fn signed_smart(b: &mut Buf, v: i32) -> io::Result<()> {
    match v {
        -64..64 => {
            b.u8((v + 64) as u8);
        }
        -16384..16384 => {
            b.u16((v + 49152) as u16);
        }
        _ => return Err(invalid(format!("model delta {v} out of range"))),
    }
    Ok(())
}

/// The point of face `f` (in model units) at texture coordinate `(u, v)`, OSRS v down.
fn at_uv(
    verts: &[([i32; 3], Option<u8>)],
    f: &Face,
    uv: [[f64; 2]; 3],
    (u, v): (f64, f64),
) -> Option<[i32; 3]> {
    let [a, b, c] = uv.map(|[u, v]| [u, 1.0 - v]);
    let (du1, dv1, du2, dv2) = (b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]);
    let det = du1 * dv2 - du2 * dv1;
    if det.abs() < 1e-9 {
        return None;
    }
    let (eu, ev) = (u - a[0], v - a[1]);
    let s = (eu * dv2 - du2 * ev) / det;
    let t = (du1 * ev - eu * dv1) / det;
    let [p, q, r] = f.v.map(|i| verts[i].0.map(f64::from));
    Some(std::array::from_fn(|k| {
        (p[k] + s * (q[k] - p[k]) + t * (r[k] - p[k])).round() as i32
    }))
}

pub(crate) fn write(mut verts: Vec<([i32; 3], Option<u8>)>, faces: &[Face]) -> io::Result<Vec<u8>> {
    let count = |n: usize, what| {
        u16::try_from(n).map_err(|_| invalid(format!("model has too many {what}")))
    };
    // Texture triangles: a textured face maps P to uv (0, 0), M to (1, 0) and N to (0, 1).
    let mut triangles: Vec<[usize; 3]> = Vec::new();
    let mut tex_flags = Vec::with_capacity(faces.len());
    for f in faces {
        if f.m.texture.is_none() {
            tex_flags.push(0);
            continue;
        }
        let pmn = match f.uv {
            None => f.v,
            Some(uv) => {
                let mut pmn = [0; 3];
                for (slot, target) in pmn.iter_mut().zip([(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)]) {
                    let p = at_uv(&verts, f, uv, target)
                        .ok_or_else(|| invalid("model face has degenerate texture coordinates"))?;
                    *slot = verts.iter().position(|v| v.0 == p).unwrap_or_else(|| {
                        verts.push((p, verts[f.v[0]].1));
                        verts.len() - 1
                    });
                }
                pmn
            }
        };
        let t = triangles.iter().position(|t| *t == pmn).unwrap_or_else(|| {
            triangles.push(pmn);
            triangles.len() - 1
        });
        if t >= MAX_TEX_TRIANGLES {
            return Err(invalid(format!(
                "model has over {MAX_TEX_TRIANGLES} texture mappings"
            )));
        }
        tex_flags.push(TEXTURED | (t as u8) << 2);
    }
    let (vertex_count, face_count) = (
        count(verts.len(), "vertices")?,
        count(faces.len(), "faces")?,
    );
    let textured = !triangles.is_empty();
    let has_alpha = faces.iter().any(|f| f.m.alpha != 0);
    let vertex_labels = verts.iter().any(|v| v.1.is_some());
    let face_labels = faces.iter().any(|f| f.label.is_some());
    let priorities: Vec<u8> = faces.iter().map(|f| f.m.priority.unwrap_or(0)).collect();
    let priority = match priorities.first() {
        Some(&p) if priorities.iter().all(|&q| q == p) => p,
        Some(_) => PER_FACE,
        None => 0,
    };
    let (mut flags, mut axes) = (
        Buf::default(),
        [Buf::default(), Buf::default(), Buf::default()],
    );
    let mut last = [0; 3];
    for (v, _) in &verts {
        let mut flag = 0;
        for (a, axis) in axes.iter_mut().enumerate() {
            if v[a] != last[a] {
                flag |= 1 << a;
                signed_smart(axis, v[a] - last[a])?;
            }
        }
        flags.u8(flag);
        last = *v;
    }
    let mut indices = Buf::default();
    let mut last = 0i32;
    for f in faces {
        let [a, b, c] = f.v.map(|i| i as i32);
        signed_smart(&mut indices, a - last)?;
        signed_smart(&mut indices, b - a)?;
        signed_smart(&mut indices, c - b)?;
        last = c;
    }
    let mut out = Buf::default();
    out.0.extend(flags.0);
    out.0.extend(std::iter::repeat_n(1u8, faces.len())); // face type 1: three explicit indices
    if priority == PER_FACE {
        out.0.extend(&priorities);
    }
    if face_labels {
        out.0.extend(faces.iter().map(|f| f.label.unwrap_or(0)));
    }
    if textured {
        out.0.extend(&tex_flags);
    }
    if vertex_labels {
        out.0.extend(verts.iter().map(|v| v.1.unwrap_or(0)));
    }
    if has_alpha {
        out.0.extend(faces.iter().map(|f| f.m.alpha));
    }
    out.0.extend(&indices.0);
    for f in faces {
        out.u16(f.m.texture.or(f.m.hsl).unwrap_or(GREY));
    }
    for t in &triangles {
        for &i in t {
            out.u16(count(i, "vertices")?);
        }
    }
    for axis in &axes {
        out.0.extend(&axis.0);
    }
    let len = |b: &Buf, what| count(b.0.len(), what);
    out.u16(vertex_count)
        .u16(face_count)
        .u8(triangles.len() as u8)
        .u8(u8::from(textured))
        .u8(priority)
        .u8(u8::from(has_alpha))
        .u8(u8::from(face_labels))
        .u8(u8::from(vertex_labels));
    out.u16(len(&axes[0], "x bytes")?)
        .u16(len(&axes[1], "y bytes")?)
        .u16(len(&axes[2], "z bytes")?);
    // The last two bytes must not read as a newer format's 0xff 0xfd..0xff marker.
    let face_bytes = len(&indices, "face bytes")?;
    if face_bytes > 0xfffc {
        return Err(invalid("model face data too large"));
    }
    out.u16(face_bytes);
    Ok(out.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hsl_matches_known_colours() {
        assert_eq!(rgb_to_hsl(0.0, 0.0, 0.0), 0);
        assert_eq!(rgb_to_hsl(1.0, 1.0, 1.0), 127);
        // Pure red: hue 0, full saturation, half lightness.
        assert_eq!(rgb_to_hsl(1.0, 0.0, 0.0), 7 << 7 | 64);
    }

    #[test]
    fn quads_fan_and_footer_counts() {
        let obj = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n";
        let m = encode(obj, |_| Ok(String::new())).unwrap();
        let f = &m[m.len() - 18..];
        assert_eq!(
            (
                u16::from_be_bytes([f[0], f[1]]),
                u16::from_be_bytes([f[2], f[3]])
            ),
            (4, 2)
        );
    }

    #[test]
    fn textures_priorities_and_labels_reach_the_footer() {
        let obj = include_str!("../../fixtures/cache-source/models/65001.obj");
        let mtl = |_: &str| Ok(include_str!("../../fixtures/cache-source/models/sign.mtl").into());
        let m = encode(obj, mtl).unwrap();
        let f = &m[m.len() - 18..];
        let u16_at = |i: usize| u16::from_be_bytes([f[i], f[i + 1]]);
        // 8 vertices plus the board's uv (1, 0) point; 4 triangles; one texture mapping.
        assert_eq!((u16_at(0), u16_at(2)), (9, 4));
        assert_eq!(&f[4..10], &[1, 1, PER_FACE, 0, 1, 1]);
        // Priorities, face labels, texture flags, then the vertex labels.
        let body = &m[9 + 4..];
        assert_eq!(&body[..4], &[0, 0, 10, 10], "priorities");
        assert_eq!(&body[4..8], &[1, 1, 2, 2], "face labels");
        let t = TEXTURED;
        assert_eq!(&body[8..12], &[0, 0, t, t], "texture flags");
        assert_eq!(&body[12..21], &[1, 1, 1, 1, 2, 2, 2, 2, 2], "vertex labels");
    }

    #[test]
    fn bad_texture_and_priority_lines_are_refused() {
        let obj = "mtllib m\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl a\nf 1 2 3\n";
        let err = |mtl: &'static str| encode(obj, |_| Ok(mtl.into())).unwrap_err().to_string();
        assert!(err("newmtl a\nmap_Kd wood.png\n").contains("texture id"));
        assert!(err("newmtl a\npriority 12\n").contains("0 to 11"));
        let flat = "mtllib m\nv 0 0 0\nv 1 0 0\nv 2 0 0\nvt 0 0\nvt 1 0\nvt 2 0\nusemtl a\nf 1/1 2/2 3/3\n";
        let e = encode(flat, |_| Ok("newmtl a\nmap_Kd 1.png\n".into())).unwrap_err();
        assert!(e.to_string().contains("degenerate"), "{e}");
    }
}
