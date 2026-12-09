//! glTF 2.0 in (a `.glb`, or a `.gltf` with its buffers in files beside it), an OSRS model out,
//! through the OBJ path's writer. Read: the default scene's node tree (translation, rotation,
//! scale or matrix), each mesh's triangle primitives (`POSITION`, `TEXCOORD_0`, indices), and
//! materials: `baseColorFactor` (linear, written as the face's HSL and alpha), a
//! `baseColorTexture` whose image is `<texture id>.png`, and `extras.priority` (0 to 11). A
//! node or mesh name ending in a number labels its vertices and faces, as an OBJ group does.
//! Units and axes are the OBJ path's: y up, one unit a tile. A skinned mesh is posed by its
//! joints at the scene's rest pose, and each vertex takes its highest-weight joint's label (a
//! joint named without a number labels as its index in the skin plus 1), so a rig moves per
//! joint, rigidly: blended weights are not kept, as the client's frames move whole labels.
//! ponytail: no data URIs, sparse accessors or morph targets; add when an export needs them.

use std::io;

use serde_json::Value as Json;

use crate::invalid;
use crate::model::{Face, Material, SCALE, label_of, rgb_to_hsl, write};

const GLB_MAGIC: u32 = 0x4654_6c67;
const CHUNK_JSON: u32 = 0x4e4f_534a;
const CHUNK_BIN: u32 = 0x004e_4942;

pub(crate) type Mat4 = [f64; 16];
pub(crate) const IDENTITY: Mat4 = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// Encode a `.glb` file, or a `.gltf` file whose buffer `uri`s `file` reads.
pub(crate) fn encode(
    data: &[u8],
    file: impl Fn(&str) -> io::Result<Vec<u8>>,
) -> io::Result<Vec<u8>> {
    let (doc, buffers) = read(data, file)?;
    let mut r = Reader {
        doc: &doc,
        buffers,
        verts: Vec::new(),
        faces: Vec::new(),
    };
    let scene = &doc["scenes"][doc["scene"].as_u64().unwrap_or(0) as usize];
    for n in ids(&scene["nodes"]) {
        r.node(n, IDENTITY, None, 0)?;
    }
    write(r.verts, &r.faces)
}

/// The JSON document and its buffers.
pub(crate) fn read(
    data: &[u8],
    file: impl Fn(&str) -> io::Result<Vec<u8>>,
) -> io::Result<(Json, Vec<Vec<u8>>)> {
    let (json, bin) = if data.get(..4) == Some(&GLB_MAGIC.to_le_bytes()) {
        glb(data)?
    } else {
        (data.to_vec(), None)
    };
    let doc: Json = serde_json::from_slice(&json).map_err(|e| invalid(format!("gltf: {e}")))?;
    let buffers = (doc["buffers"].as_array().into_iter().flatten())
        .enumerate()
        .map(|(i, b)| match (b["uri"].as_str(), &bin) {
            (None, Some(bin)) if i == 0 => Ok(bin.clone()),
            (Some(uri), _) if uri.starts_with("data:") => Err(invalid(
                "gltf: data URIs are not read; export .glb or a separate .bin",
            )),
            (Some(uri), _) => file(uri),
            _ => Err(invalid(format!("gltf: buffer {i} has no data"))),
        })
        .collect::<io::Result<Vec<_>>>()?;
    Ok((doc, buffers))
}

/// The JSON chunk and the binary chunk of a `.glb`.
fn glb(data: &[u8]) -> io::Result<(Vec<u8>, Option<Vec<u8>>)> {
    let u32_at = |at: usize| {
        (data.get(at..at + 4))
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .ok_or_else(|| invalid("glb: truncated"))
    };
    let (mut json, mut bin) = (None, None);
    let mut at = 12;
    while at < data.len() {
        let (len, kind) = (u32_at(at)? as usize, u32_at(at + 4)?);
        let body = (data.get(at + 8..at + 8 + len)).ok_or_else(|| invalid("glb: truncated"))?;
        match kind {
            CHUNK_JSON => json = Some(body.to_vec()),
            CHUNK_BIN => bin = Some(body.to_vec()),
            _ => {}
        }
        at += 8 + len;
    }
    Ok((json.ok_or_else(|| invalid("glb: no JSON chunk"))?, bin))
}

/// Node `i`'s label: its name's number, else, for a skin joint, its index in the skin plus 1.
pub(crate) fn node_label(doc: &Json, i: usize) -> Option<u8> {
    doc["nodes"][i]["name"]
        .as_str()
        .and_then(label_of)
        .or_else(|| {
            (doc["skins"].as_array()?.iter())
                .find_map(|s| ids(&s["joints"]).position(|j| j == i))
                .and_then(|j| u8::try_from(j + 1).ok())
        })
}

/// Every scene node's rest world matrix.
fn worlds(doc: &Json) -> io::Result<Vec<Option<Mat4>>> {
    fn walk(
        doc: &Json,
        i: usize,
        parent: Mat4,
        out: &mut Vec<Option<Mat4>>,
        depth: usize,
    ) -> io::Result<()> {
        if depth > 64 || i >= out.len() {
            return Err(invalid("gltf: bad node tree"));
        }
        let m = mul(&parent, &local(&doc["nodes"][i]));
        out[i] = Some(m);
        ids(&doc["nodes"][i]["children"]).try_for_each(|c| walk(doc, c, m, out, depth + 1))
    }
    let mut out = vec![None; doc["nodes"].as_array().map_or(0, Vec::len)];
    let scene = &doc["scenes"][doc["scene"].as_u64().unwrap_or(0) as usize];
    for n in ids(&scene["nodes"]) {
        walk(doc, n, IDENTITY, &mut out, 0)?;
    }
    Ok(out)
}

pub(crate) fn ids(v: &Json) -> impl Iterator<Item = usize> + '_ {
    (v.as_array().into_iter().flatten()).filter_map(|i| Some(i.as_u64()? as usize))
}

pub(crate) fn floats<const N: usize>(v: &Json) -> Option<[f64; N]> {
    let a = v.as_array().filter(|a| a.len() == N)?;
    let mut out = [0.0; N];
    for (o, x) in out.iter_mut().zip(a) {
        *o = x.as_f64()?;
    }
    Some(out)
}

/// Column-major `a * b`.
pub(crate) fn mul(a: &Mat4, b: &Mat4) -> Mat4 {
    std::array::from_fn(|i| {
        let (col, row) = (i / 4, i % 4);
        (0..4).map(|k| a[k * 4 + row] * b[col * 4 + k]).sum()
    })
}

/// A node's local matrix from `matrix` or translation, rotation (x, y, z, w) and scale.
pub(crate) fn local(n: &Json) -> Mat4 {
    if let Some(m) = floats::<16>(&n["matrix"]) {
        return m;
    }
    let [tx, ty, tz] = floats(&n["translation"]).unwrap_or([0.0; 3]);
    let [x, y, z, w] = floats(&n["rotation"]).unwrap_or([0.0, 0.0, 0.0, 1.0]);
    let [sx, sy, sz] = floats(&n["scale"]).unwrap_or([1.0; 3]);
    [
        (1.0 - 2.0 * (y * y + z * z)) * sx,
        2.0 * (x * y + z * w) * sx,
        2.0 * (x * z - y * w) * sx,
        0.0,
        2.0 * (x * y - z * w) * sy,
        (1.0 - 2.0 * (x * x + z * z)) * sy,
        2.0 * (y * z + x * w) * sy,
        0.0,
        2.0 * (x * z + y * w) * sz,
        2.0 * (y * z - x * w) * sz,
        (1.0 - 2.0 * (x * x + y * y)) * sz,
        0.0,
        tx,
        ty,
        tz,
        1.0,
    ]
}

/// Linear to sRGB: `baseColorFactor` is linear, the client's HSL is display colour.
fn srgb(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

pub(crate) struct Reader<'a> {
    pub(crate) doc: &'a Json,
    pub(crate) buffers: Vec<Vec<u8>>,
    pub(crate) verts: Vec<([i32; 3], Option<u8>)>,
    pub(crate) faces: Vec<Face>,
}

impl Reader<'_> {
    fn node(&mut self, i: usize, parent: Mat4, label: Option<u8>, depth: usize) -> io::Result<()> {
        if depth > 64 {
            return Err(invalid("gltf: node tree too deep"));
        }
        let n = &self.doc["nodes"][i];
        let m = mul(&parent, &local(n));
        let label = node_label(self.doc, i).or(label);
        if let Some(mesh) = n["mesh"].as_u64() {
            let skin = n["skin"].as_u64().map(|s| s as usize);
            self.mesh(mesh as usize, &m, label, skin)?;
        }
        for c in ids(&n["children"]) {
            self.node(c, m, label, depth + 1)?;
        }
        Ok(())
    }

    /// A skin's joints, each with its rest world matrix times its inverse bind matrix.
    fn joints(&self, skin: usize) -> io::Result<Vec<(usize, Mat4)>> {
        let bad = |what: &str| invalid(format!("gltf: skin {skin}: {what}"));
        let s = &self.doc["skins"][skin];
        let joints: Vec<usize> = ids(&s["joints"]).collect();
        let ibm = match s["inverseBindMatrices"].as_u64() {
            Some(a) => self.accessor(a as usize, 16)?,
            None => joints.iter().flat_map(|_| IDENTITY).collect(),
        };
        if joints.is_empty() || ibm.len() != joints.len() * 16 {
            return Err(bad("joints and inverse bind matrices differ"));
        }
        let worlds = worlds(self.doc)?;
        (joints.iter().zip(ibm.chunks(16)))
            .map(|(&j, ibm)| {
                let w = (worlds.get(j).copied().flatten())
                    .ok_or_else(|| bad(&format!("joint {j} is not in the scene")))?;
                Ok((j, mul(&w, &std::array::from_fn(|k| ibm[k]))))
            })
            .collect()
    }

    fn mesh(
        &mut self,
        i: usize,
        m: &Mat4,
        label: Option<u8>,
        skin: Option<usize>,
    ) -> io::Result<()> {
        let bad = |what: &str| invalid(format!("gltf: mesh {i}: {what}"));
        let mesh = &self.doc["meshes"][i];
        let label = mesh["name"].as_str().and_then(label_of).or(label);
        for p in mesh["primitives"].as_array().into_iter().flatten() {
            if p["mode"].as_u64().unwrap_or(4) != 4 {
                return Err(bad("a primitive is not triangles"));
            }
            let at = |k: &str| p["attributes"][k].as_u64().map(|a| a as usize);
            let pos = self.accessor(at("POSITION").ok_or_else(|| bad("no POSITION"))?, 3)?;
            let uv = at("TEXCOORD_0").map(|a| self.accessor(a, 2)).transpose()?;
            let count = pos.len() / 3;
            // Per vertex: its matrix and label; a skinned one blends its joints, labelled by the heaviest.
            let mut posed = vec![(*m, label); count];
            if let Some(skin) = skin {
                let joints = self.joints(skin)?;
                let mut sets = Vec::new();
                for k in 0.. {
                    match (at(&format!("JOINTS_{k}")), at(&format!("WEIGHTS_{k}"))) {
                        (Some(j), Some(w)) => {
                            sets.push((self.accessor(j, 4)?, self.accessor(w, 4)?))
                        }
                        _ => break,
                    }
                }
                if sets
                    .iter()
                    .any(|(j, w)| j.len() != count * 4 || w.len() != count * 4)
                {
                    return Err(bad("JOINTS and WEIGHTS counts differ from POSITION's"));
                }
                if sets.is_empty() {
                    return Err(bad("a skinned primitive has no JOINTS_0 and WEIGHTS_0"));
                }
                for (v, out) in posed.iter_mut().enumerate() {
                    let (mut blend, mut total, mut best) = ([0.0; 16], 0.0, (0.0, None));
                    for (js, ws) in &sets {
                        for (&j, &w) in js[v * 4..v * 4 + 4].iter().zip(&ws[v * 4..v * 4 + 4]) {
                            if w <= 0.0 {
                                continue;
                            }
                            let (node, jm) = *joints
                                .get(j as usize)
                                .ok_or_else(|| bad("a joint index is past its skin"))?;
                            blend.iter_mut().zip(jm).for_each(|(b, j)| *b += w * j);
                            total += w;
                            if w > best.0 {
                                best = (w, Some(node));
                            }
                        }
                    }
                    if let (true, Some(node)) = (total > 0.0, best.1) {
                        *out = (
                            blend.map(|b| b / total),
                            node_label(self.doc, node).or(label),
                        );
                    }
                }
            }
            let base = self.verts.len();
            for (c, (m, label)) in pos.chunks(3).zip(&posed) {
                let w: [f64; 3] = std::array::from_fn(|r| {
                    m[r] * c[0] + m[4 + r] * c[1] + m[8 + r] * c[2] + m[12 + r]
                });
                let p = [w[0], -w[1], -w[2]].map(|v| (v * SCALE).round() as i32);
                self.verts.push((p, *label));
            }
            let index: Vec<usize> = match p["indices"].as_u64() {
                Some(a) => (self.accessor(a as usize, 1)?.into_iter())
                    .map(|v| v as usize)
                    .collect(),
                None => (0..count).collect(),
            };
            if !index.len().is_multiple_of(3) || index.iter().any(|&v| v >= count) {
                return Err(bad("bad indices"));
            }
            let material = self.material(p["material"].as_u64())?;
            for t in index.chunks(3) {
                let t = [t[0], t[1], t[2]];
                // glTF's v is down; the writer takes OBJ's, up.
                let uv = uv
                    .as_ref()
                    .map(|uv| t.map(|v| [uv[v * 2], 1.0 - uv[v * 2 + 1]]));
                self.faces.push(Face {
                    v: t.map(|v| base + v),
                    m: material,
                    uv,
                    // A skinned face takes its first corner's joint.
                    label: if skin.is_some() { posed[t[0]].1 } else { label },
                });
            }
        }
        Ok(())
    }

    fn material(&self, i: Option<u64>) -> io::Result<Material> {
        let Some(i) = i else {
            return Ok(Material::default());
        };
        let m = &self.doc["materials"][i as usize];
        let pbr = &m["pbrMetallicRoughness"];
        let [r, g, b, a] = floats(&pbr["baseColorFactor"]).unwrap_or([1.0; 4]);
        let texture = match pbr["baseColorTexture"]["index"].as_u64() {
            None => None,
            Some(t) => {
                let image = self.doc["textures"][t as usize]["source"].as_u64();
                let image = &self.doc["images"][image.unwrap_or(u64::MAX) as usize];
                let uri = image["uri"].as_str().unwrap_or_default();
                let stem = uri.rsplit(['/', '\\']).next().unwrap_or_default();
                let id = stem.split('.').next().and_then(|s| s.parse().ok());
                Some(id.ok_or_else(|| {
                    invalid(format!(
                        "gltf: texture image {uri:?} is not <texture id>.png"
                    ))
                })?)
            }
        };
        let priority = match m["extras"]["priority"].as_f64() {
            None => None,
            Some(p) if (0.0..=11.0).contains(&p) => Some(p as u8),
            Some(_) => return Err(invalid("gltf: material priority is 0 to 11")),
        };
        Ok(Material {
            hsl: Some(rgb_to_hsl(srgb(r), srgb(g), srgb(b))),
            alpha: ((1.0 - a.clamp(0.0, 1.0)) * 255.0).round() as u8,
            texture,
            priority,
        })
    }

    /// An accessor's values, `width` per element (SCALAR, VEC2, VEC3, VEC4, MAT4).
    pub(crate) fn accessor(&self, i: usize, width: usize) -> io::Result<Vec<f64>> {
        let a = &self.doc["accessors"][i];
        let bad = |what: &str| invalid(format!("gltf: accessor {i}: {what}"));
        if a.get("sparse").is_some() {
            return Err(bad("sparse accessors are not read"));
        }
        let want = match width {
            16 => "MAT4",
            w => ["SCALAR", "VEC2", "VEC3", "VEC4"][w - 1],
        };
        if a["type"].as_str() != Some(want) {
            return Err(bad(&format!("expected {want}")));
        }
        let count = a["count"].as_u64().ok_or_else(|| bad("no count"))? as usize;
        let kind = a["componentType"]
            .as_u64()
            .ok_or_else(|| bad("no componentType"))?;
        let size = match kind {
            5120 | 5121 => 1,
            5122 | 5123 => 2,
            5125 | 5126 => 4,
            _ => return Err(bad("component type not read")),
        };
        let view = a["bufferView"]
            .as_u64()
            .ok_or_else(|| bad("no bufferView"))?;
        let view = &self.doc["bufferViews"][view as usize];
        let buf = (self
            .buffers
            .get(view["buffer"].as_u64().unwrap_or(0) as usize))
        .ok_or_else(|| bad("no buffer"))?;
        let start = view["byteOffset"].as_u64().unwrap_or(0) as usize
            + a["byteOffset"].as_u64().unwrap_or(0) as usize;
        let stride = view["byteStride"]
            .as_u64()
            .map_or(size * width, |s| s as usize);
        let norm = a["normalized"] == true;
        let mut out = Vec::with_capacity(count * width);
        for e in 0..count {
            for c in 0..width {
                let at = start + e * stride + c * size;
                let b = buf
                    .get(at..at + size)
                    .ok_or_else(|| bad("past its buffer"))?;
                out.push(match (kind, norm) {
                    (5120, true) => (f64::from(b[0] as i8) / 127.0).max(-1.0),
                    (5122, true) => {
                        (f64::from(i16::from_le_bytes([b[0], b[1]])) / 32767.0).max(-1.0)
                    }
                    (5120, false) => f64::from(b[0] as i8),
                    (5122, false) => f64::from(i16::from_le_bytes([b[0], b[1]])),
                    (5121, true) => f64::from(b[0]) / 255.0,
                    (5121, false) => f64::from(b[0]),
                    (5123, true) => f64::from(u16::from_le_bytes([b[0], b[1]])) / 65535.0,
                    (5123, false) => f64::from(u16::from_le_bytes([b[0], b[1]])),
                    (5125, _) => f64::from(u32::from_le_bytes([b[0], b[1], b[2], b[3]])),
                    _ => f64::from(f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
                });
            }
        }
        Ok(out)
    }
}

/// A two-joint skinned quad: joints `root` (0) and `arm` (1, at y 1), unnamed by number so
/// labelled 1 and 2; the lower vertices lean on the root, the upper on the arm. The mesh
/// node's own offset is ignored, as the glTF spec has it. Animation `wave` turns the arm and
/// lifts the root.
#[cfg(test)]
pub(crate) fn skinned_fixture() -> (String, Vec<u8>) {
    let f = |v: &[f32]| v.iter().flat_map(|f| f.to_le_bytes()).collect::<Vec<u8>>();
    let mut bin = f(&[0., 0., 0., 1., 0., 0., 0., 1.5, 0., 1., 1.5, 0.]); // 0: 48 positions
    bin.extend([0u8, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]); // 48: 16 joints
    bin.extend(f(&[
        0.8, 0.2, 0., 0., 1., 0., 0., 0., 0.3, 0.7, 0., 0., 1., 0., 0., 0.,
    ])); // 64: 64 weights
    bin.extend([0u8, 0, 1, 0, 2, 0, 2, 0, 1, 0, 3, 0]); // 128: 12 indices
    let mut ibm = IDENTITY.map(|v| v as f32).to_vec();
    ibm.extend([
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., -1., 0., 1.,
    ]);
    bin.extend(f(&ibm)); // 140: 128 inverse bind matrices
    bin.extend(f(&[0., 1.])); // 268: 8 times
    let h = std::f32::consts::FRAC_1_SQRT_2;
    bin.extend(f(&[0., 0., 0., 1., 0., 0., h, h])); // 276: 32 rotations
    bin.extend(f(&[0., 0., 0., 0., 0.5, 0.])); // 308: 24 translations
    let json = r#"{"scene":0,"scenes":[{"nodes":[0,2]}],
        "nodes":[{"name":"root","children":[1]},{"name":"arm","translation":[0,1,0]},
                 {"mesh":0,"skin":0,"translation":[5,0,0]}],
        "skins":[{"joints":[0,1],"inverseBindMatrices":4}],
        "meshes":[{"primitives":[{"attributes":{"POSITION":0,"JOINTS_0":1,"WEIGHTS_0":2},"indices":3}]}],
        "accessors":[
          {"bufferView":0,"componentType":5126,"count":4,"type":"VEC3"},
          {"bufferView":1,"componentType":5121,"count":4,"type":"VEC4"},
          {"bufferView":2,"componentType":5126,"count":4,"type":"VEC4"},
          {"bufferView":3,"componentType":5123,"count":6,"type":"SCALAR"},
          {"bufferView":4,"componentType":5126,"count":2,"type":"MAT4"},
          {"bufferView":5,"componentType":5126,"count":2,"type":"SCALAR"},
          {"bufferView":6,"componentType":5126,"count":2,"type":"VEC4"},
          {"bufferView":7,"componentType":5126,"count":2,"type":"VEC3"}],
        "bufferViews":[
          {"buffer":0,"byteOffset":0,"byteLength":48},{"buffer":0,"byteOffset":48,"byteLength":16},
          {"buffer":0,"byteOffset":64,"byteLength":64},{"buffer":0,"byteOffset":128,"byteLength":12},
          {"buffer":0,"byteOffset":140,"byteLength":128},{"buffer":0,"byteOffset":268,"byteLength":8},
          {"buffer":0,"byteOffset":276,"byteLength":32},{"buffer":0,"byteOffset":308,"byteLength":24}],
        "animations":[{"name":"wave","samplers":[{"input":5,"output":6},{"input":5,"output":7}],
          "channels":[{"sampler":0,"target":{"node":1,"path":"rotation"}},
                      {"sampler":1,"target":{"node":0,"path":"translation"}}]}],
        "buffers":[{"uri":"s.bin","byteLength":332}]}"#;
    (json.into(), bin)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A skinned mesh writes its joints' labels and rest pose: the same model as an OBJ whose
    /// groups are the joints.
    #[test]
    fn skinned_vertices_take_their_heaviest_joints_label() {
        let (json, bin) = skinned_fixture();
        let obj = "g root_1\nv 0 0 0\nv 1 0 0\ng arm_2\nv 0 1.5 0\nv 1 1.5 0\n\
                   g root_1\nf 1 2 3\ng arm_2\nf 3 2 4\n";
        let from_obj = crate::model::encode(obj, |_| unreachable!()).unwrap();
        assert_eq!(
            encode(json.as_bytes(), |_| Ok(bin.clone())).unwrap(),
            from_obj
        );
        let no_weights = json.replace(r#","JOINTS_0":1,"WEIGHTS_0":2"#, "");
        let e = encode(no_weights.as_bytes(), |_| Ok(bin.clone())).unwrap_err();
        assert!(e.to_string().contains("no JOINTS_0"), "{e}");
    }

    /// The hello sign as a `.glb` (node transform, indices, uv, texture, priority, labels)
    /// writes the same model as its OBJ.
    #[test]
    fn the_glb_sign_writes_the_obj_signs_model() {
        let glb = include_bytes!("../../fixtures/cache-source/models/65002.glb");
        let obj = include_str!("../../fixtures/cache-source/models/65001.obj");
        let mtl = include_str!("../../fixtures/cache-source/models/sign.mtl");
        let from_obj = crate::model::encode(obj, |_| Ok(mtl.into())).unwrap();
        assert_eq!(encode(glb, |_| unreachable!()).unwrap(), from_obj);
    }

    #[test]
    fn a_gltf_reads_its_bin_and_refuses_what_it_cannot_read() {
        let json = r#"{"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0,"scale":[2,2,2]}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],
            "accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"}],
            "bufferViews":[{"buffer":0,"byteLength":36}],"buffers":[{"uri":"m.bin"}]}"#;
        let bin: Vec<u8> = [0f32, 0., 0., 1., 0., 0., 0., 1., 0.]
            .iter()
            .flat_map(|f| f.to_le_bytes())
            .collect();
        let m = encode(json.as_bytes(), |uri| {
            assert_eq!(uri, "m.bin");
            Ok(bin.clone())
        })
        .unwrap();
        let f = &m[m.len() - 18..];
        assert_eq!((f[1], f[3]), (3, 1), "3 vertices, 1 face");
        let data = json.replace("m.bin", "data:application/octet-stream;base64,AAAA");
        let e = encode(data.as_bytes(), |_| unreachable!()).unwrap_err();
        assert!(e.to_string().contains("data URIs"), "{e}");
        let lines = json.replace(r#""attributes""#, r#""mode":1,"attributes""#);
        let e = encode(lines.as_bytes(), |_| Ok(bin.clone())).unwrap_err();
        assert!(e.to_string().contains("not triangles"), "{e}");
    }
}
