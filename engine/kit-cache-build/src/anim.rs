//! Animations: `anims/<id>.glb` or `.gltf` node animations, sampled into OSRS frames over the
//! labelled vertices a model's group and node names give, and `seq.json` sequences that play
//! them. Anim `<id>` writes skeleton (framemap) `<id>` in index 1 and frame group `<id>` in
//! index 0. Each animated node that labels vertices (its own name, its mesh's, or a
//! descendant's) becomes four framemap entries: an origin at its rest position, a rotate, a
//! scale and a translate over every label at or under it; children come before parents, so a
//! parent's motion carries its children, as in the glTF. A skin's joints are nodes like any
//! other, labelled as the model's skinned vertices are (`gltf::node_label`).
//! ponytail: node TRS only (no morph targets); scale is applied on the model axes
//! after rotating, so non-uniform scale on a rotated node is approximate.

use std::collections::{BTreeMap, BTreeSet};
use std::io;

use serde::Deserialize;
use serde_json::Value as Json;

use crate::build::Buf;
use crate::gltf::{IDENTITY, Mat4, Reader, floats, ids, local, mul, node_label};
use crate::invalid;
use crate::model::{SCALE, label_of};

/// One `seq.json` entry: a sequence playing animation `animation` of `anims/<anim>`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeqDef {
    pub id: u32,
    pub anim: u16,
    /// The glTF animation's name.
    pub animation: String,
    /// Client cycles (20 ms) per frame; the animation is sampled at this step.
    #[serde(default = "four")]
    pub frame_length: u16,
    /// Frames to step back when the seq loops (opcode 2).
    pub frame_step: Option<u16>,
    pub forced_priority: Option<u8>,
    pub max_loops: Option<u8>,
    pub precedence_animating: Option<u8>,
    pub priority: Option<u8>,
    pub replay_mode: Option<u8>,
    pub raw: Option<String>,
}

fn four() -> u16 {
    4
}

const ORIGIN: u8 = 0;
const TRANSLATE: u8 = 1;
const ROTATE: u8 = 2;
const SCALE_TYPE: u8 = 3;
/// Seconds per client cycle.
const CYCLE: f64 = 0.02;

#[derive(Clone, Copy)]
struct Trs {
    t: [f64; 3],
    r: [f64; 4],
    s: [f64; 3],
}

impl Trs {
    fn matrix(&self) -> Mat4 {
        local(&serde_json::json!({ "translation": self.t, "rotation": self.r, "scale": self.s }))
    }
}

struct Bone {
    node: usize,
    labels: Vec<u8>,
    /// The parent's rest world matrix.
    parent: Mat4,
    rest: Trs,
    /// The rest position in model units.
    pivot: [f64; 3],
}

struct Channel {
    node: usize,
    /// 0 translation, 1 rotation, 2 scale.
    path: usize,
    times: Vec<f64>,
    values: Vec<f64>,
    step: bool,
}

/// A glTF's animated nodes and its animations by name.
pub struct Skeleton {
    bones: Vec<Bone>,
    animations: BTreeMap<String, Vec<Channel>>,
}

/// Read a `.glb`, or a `.gltf` whose buffer `uri`s `file` reads.
pub(crate) fn read(
    data: &[u8],
    file: impl Fn(&str) -> io::Result<Vec<u8>>,
) -> io::Result<Skeleton> {
    let (doc, buffers) = crate::gltf::read(data, file)?;
    let r = Reader {
        doc: &doc,
        buffers,
        verts: Vec::new(),
        faces: Vec::new(),
    };
    let mut animations = BTreeMap::new();
    for (a, anim) in (doc["animations"].as_array().into_iter().flatten()).enumerate() {
        let bad = |what: &str| invalid(format!("gltf: animation {a}: {what}"));
        let name = anim["name"].as_str().ok_or_else(|| bad("no name"))?;
        let mut channels = Vec::new();
        for c in anim["channels"].as_array().into_iter().flatten() {
            let node =
                (c["target"]["node"].as_u64()).ok_or_else(|| bad("a channel has no node"))?;
            let (path, width) = match c["target"]["path"].as_str() {
                Some("translation") => (0, 3),
                Some("rotation") => (1, 4),
                Some("scale") => (2, 3),
                _ => return Err(bad("only translation, rotation and scale are read")),
            };
            let s = &anim["samplers"][c["sampler"].as_u64().unwrap_or(u64::MAX) as usize];
            let input = s["input"]
                .as_u64()
                .ok_or_else(|| bad("a sampler has no input"))?;
            let output = s["output"]
                .as_u64()
                .ok_or_else(|| bad("a sampler has no output"))?;
            // CUBICSPLINE keys are read as linear between their values.
            let (step, keys) = match s["interpolation"].as_str().unwrap_or("LINEAR") {
                "STEP" => (true, 1),
                "LINEAR" => (false, 1),
                "CUBICSPLINE" => (false, 3),
                i => return Err(bad(&format!("interpolation {i} is not read"))),
            };
            let times = r.accessor(input as usize, 1)?;
            let values = r.accessor(output as usize, width)?;
            if times.is_empty() || values.len() != times.len() * width * keys {
                return Err(bad("a sampler's input and output counts differ"));
            }
            let values = if keys == 3 {
                (values.chunks(width * 3))
                    .flat_map(|k| k[width..width * 2].to_vec())
                    .collect()
            } else {
                values
            };
            channels.push(Channel {
                node: node as usize,
                path,
                times,
                values,
                step,
            });
        }
        if animations.insert(name.to_string(), channels).is_some() {
            return Err(bad(&format!("two animations are named {name}")));
        }
    }
    let animated: BTreeSet<usize> = animations.values().flatten().map(|c| c.node).collect();
    let mut bones = Vec::new();
    let scene = &doc["scenes"][doc["scene"].as_u64().unwrap_or(0) as usize];
    for n in ids(&scene["nodes"]) {
        walk(&doc, n, IDENTITY, &animated, &mut bones, 0)?;
    }
    if let Some(n) = animated
        .iter()
        .find(|n| !bones.iter().any(|b| b.node == **n))
    {
        return Err(invalid(format!(
            "gltf: animated node {n} labels no vertices, or is not in the scene"
        )));
    }
    Ok(Skeleton { bones, animations })
}

/// Push node `i`'s animated descendants, then `i` if animated; return the labels at or under it.
fn walk(
    doc: &Json,
    i: usize,
    parent: Mat4,
    animated: &BTreeSet<usize>,
    bones: &mut Vec<Bone>,
    depth: usize,
) -> io::Result<BTreeSet<u8>> {
    if depth > 64 {
        return Err(invalid("gltf: node tree too deep"));
    }
    let n = &doc["nodes"][i];
    let world = mul(&parent, &local(n));
    let mut labels: BTreeSet<u8> = node_label(doc, i).into_iter().collect();
    if let Some(m) = n["mesh"].as_u64() {
        labels.extend(
            doc["meshes"][m as usize]["name"]
                .as_str()
                .and_then(label_of),
        );
    }
    for c in ids(&n["children"]) {
        labels.extend(walk(doc, c, world, animated, bones, depth + 1)?);
    }
    if animated.contains(&i) && !labels.is_empty() {
        if n.get("matrix").is_some() {
            return Err(invalid(format!(
                "gltf: animated node {i} has a matrix, not TRS"
            )));
        }
        bones.push(Bone {
            node: i,
            labels: labels.iter().copied().collect(),
            parent,
            rest: Trs {
                t: floats(&n["translation"]).unwrap_or([0.0; 3]),
                r: floats(&n["rotation"]).unwrap_or([0.0, 0.0, 0.0, 1.0]),
                s: floats(&n["scale"]).unwrap_or([1.0; 3]),
            },
            pivot: [world[12] * SCALE, -world[13] * SCALE, -world[14] * SCALE],
        });
    }
    Ok(labels)
}

impl Channel {
    fn sample(&self, t: f64) -> Vec<f64> {
        let w = self.values.len() / self.times.len();
        let key = |k: usize| &self.values[k * w..k * w + w];
        let Some(k) = self.times.iter().rposition(|&k| k <= t) else {
            return key(0).to_vec();
        };
        if k == self.times.len() - 1 || self.step {
            return key(k).to_vec();
        }
        let f = (t - self.times[k]) / (self.times[k + 1] - self.times[k]);
        let (a, b) = (key(k), key(k + 1));
        if self.path != 1 {
            return a.iter().zip(b).map(|(a, b)| a + (b - a) * f).collect();
        }
        // Normalized lerp on the shorter arc.
        let dot: f64 = a.iter().zip(b).map(|(a, b)| a * b).sum();
        let sign = if dot < 0.0 { -1.0 } else { 1.0 };
        let q: Vec<f64> = (a.iter().zip(b))
            .map(|(a, b)| a + (sign * b - a) * f)
            .collect();
        let len = q.iter().map(|v| v * v).sum::<f64>().sqrt();
        q.iter().map(|v| v / len).collect()
    }
}

/// Inverse of an affine column-major matrix.
fn inverse(m: &Mat4) -> Mat4 {
    let a = |r: usize, c: usize| m[c * 4 + r];
    let det = a(0, 0) * (a(1, 1) * a(2, 2) - a(1, 2) * a(2, 1))
        - a(0, 1) * (a(1, 0) * a(2, 2) - a(1, 2) * a(2, 0))
        + a(0, 2) * (a(1, 0) * a(2, 1) - a(1, 1) * a(2, 0));
    let mut out = IDENTITY;
    for r in 0..3 {
        for c in 0..3 {
            let (r1, r2) = ((c + 1) % 3, (c + 2) % 3);
            let (c1, c2) = ((r + 1) % 3, (r + 2) % 3);
            out[c * 4 + r] = (a(r1, c1) * a(r2, c2) - a(r1, c2) * a(r2, c1)) / det;
        }
    }
    for r in 0..3 {
        out[12 + r] = -(0..3).map(|k| out[k * 4 + r] * m[12 + k]).sum::<f64>();
    }
    out
}

/// Radians to the client's 256ths of a turn, -128 to 127.
fn turn(rad: f64) -> i32 {
    ((rad * 128.0 / std::f64::consts::PI).round() as i32 + 128).rem_euclid(256) - 128
}

impl Skeleton {
    /// The framemap: per bone an origin, a rotate, a scale and a translate.
    fn framemap(&self) -> io::Result<Vec<u8>> {
        let count = u8::try_from(self.bones.len() * 4)
            .map_err(|_| invalid("anim: more than 63 animated nodes"))?;
        let mut b = Buf::default();
        b.u8(count);
        for _ in &self.bones {
            b.u8(ORIGIN).u8(ROTATE).u8(SCALE_TYPE).u8(TRANSLATE);
        }
        for bone in &self.bones {
            let n = bone.labels.len() as u8;
            b.u8(0).u8(n).u8(n).u8(n);
        }
        for bone in &self.bones {
            for _ in 0..3 {
                b.0.extend(&bone.labels);
            }
        }
        Ok(b.0)
    }

    /// A frame file over framemap `id`: `channels` sampled at `t` seconds.
    fn frame(&self, id: u16, channels: &[Channel], t: f64) -> io::Result<Vec<u8>> {
        let mut flags = Vec::new();
        let mut values = Buf::default();
        for bone in &self.bones {
            let mut trs = bone.rest;
            for c in channels.iter().filter(|c| c.node == bone.node) {
                let v = c.sample(t);
                match c.path {
                    0 => trs.t = [v[0], v[1], v[2]],
                    1 => trs.r = [v[0], v[1], v[2], v[3]],
                    _ => trs.s = [v[0], v[1], v[2]],
                }
            }
            // The node's motion in the rest pose's world space, then in model axes (x, -y, -z).
            let delta = mul(&trs.matrix(), &inverse(&bone.rest.matrix()));
            let x = mul(&mul(&bone.parent, &delta), &inverse(&bone.parent));
            let k = [1.0, -1.0, -1.0];
            let m: [[f64; 3]; 3] =
                std::array::from_fn(|r| std::array::from_fn(|c| k[r] * k[c] * x[c * 4 + r]));
            let p = bone.pivot;
            let moved: [f64; 3] = std::array::from_fn(|r| {
                (0..3).map(|c| m[r][c] * p[c]).sum::<f64>() + k[r] * x[12 + r] * SCALE
            });
            let s: [f64; 3] = m.map(|row| row.iter().map(|v| v * v).sum::<f64>().sqrt());
            let rot: [[f64; 3]; 3] = std::array::from_fn(|r| m[r].map(|v| v / s[r]));
            // rot = yaw(Y) * pitch(X) * roll(Z), the client's order (`Model.transform0`).
            let pitch = (-rot[1][2]).clamp(-1.0, 1.0).asin();
            let (yaw, roll) = if pitch.cos() > 1e-6 {
                (rot[0][2].atan2(rot[2][2]), (-rot[1][0]).atan2(rot[1][1]))
            } else {
                ((-rot[2][0]).atan2(rot[0][0]), 0.0)
            };
            let rotate = [turn(pitch), turn(yaw), turn(roll)];
            let scale = s.map(|v| (v * 128.0).round() as i32);
            let translate: [i32; 3] = std::array::from_fn(|r| (moved[r] - p[r]).round() as i32);
            let moves = rotate != [0; 3] || scale != [128; 3] || translate != [0; 3];
            let origin = if moves {
                p.map(|v| v.round() as i32)
            } else {
                [0; 3]
            };
            for (vals, rest) in [(origin, 0), (rotate, 0), (scale, 128), (translate, 0)] {
                let mut flag = 0;
                for (i, v) in vals.iter().enumerate() {
                    if *v != rest {
                        flag |= 1 << i;
                        smart2(&mut values, *v)?;
                    }
                }
                flags.push(flag);
            }
        }
        let mut b = Buf::default();
        b.u16(id).u8(flags.len() as u8);
        b.0.extend(flags);
        b.0.extend(values.0);
        Ok(b.0)
    }

    /// Anim `id`'s framemap, its frames by file id, and each of `seqs` by seq id.
    pub(crate) fn encode(&self, id: u16, seqs: &[&SeqDef]) -> io::Result<Encoded> {
        let mut frames = BTreeMap::new();
        let mut out = Vec::new();
        for seq in seqs {
            let bad = |what: &str| invalid(format!("seq {}: {what}", seq.id));
            let channels = (self.animations.get(&seq.animation))
                .ok_or_else(|| bad(&format!("anim {id} has no animation {:?}", seq.animation)))?;
            if seq.frame_length == 0 {
                return Err(bad("frame_length is at least 1"));
            }
            let end = (channels.iter().filter_map(|c| c.times.last())).fold(0.0, |a, b| b.max(a));
            let step = f64::from(seq.frame_length) * CYCLE;
            // Up to the end, not at it (a loop's last key equals its first); keys are f32.
            let count = ((end / step - 1e-4).ceil() as usize).max(1);
            let first = frames.len();
            if first + count > usize::from(u16::MAX) {
                return Err(invalid(format!("anim {id}: more than 65535 frames")));
            }
            for k in 0..count {
                frames.insert(
                    (first + k) as u32,
                    self.frame(id, channels, k as f64 * step)?,
                );
            }
            let mut b = Buf::default();
            b.u8(1).u16(count as u16);
            (0..count).for_each(|_| {
                b.u16(seq.frame_length);
            });
            (first..first + count).for_each(|f| {
                b.u16(f as u16);
            });
            (0..count).for_each(|_| {
                b.u16(id);
            });
            if let Some(v) = seq.frame_step {
                b.u8(2).u16(v);
            }
            for (op, v) in [
                (5, seq.forced_priority),
                (8, seq.max_loops),
                (9, seq.precedence_animating),
                (10, seq.priority),
                (11, seq.replay_mode),
            ] {
                if let Some(v) = v {
                    b.u8(op).u8(v);
                }
            }
            b.raw(seq.raw.as_deref())?;
            out.push((seq.id, b.u8(0).0.clone()));
        }
        Ok((self.framemap()?, frames, out))
    }
}

/// A framemap, frames by file id, and seqs by id.
pub(crate) type Encoded = (Vec<u8>, BTreeMap<u32, Vec<u8>>, Vec<(u32, Vec<u8>)>);

/// The client's `readSmart2`: one byte for -64 to 63, else two.
fn smart2(b: &mut Buf, v: i32) -> io::Result<()> {
    match v {
        -64..64 => b.u8((v + 64) as u8),
        -16384..16384 => b.u16((v + 49152) as u16),
        _ => return Err(invalid(format!("anim: frame value {v} is past 16383"))),
    };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A skin's joints animate as nodes over the labels their skinned vertices take: the arm
    /// moves label 2 about its rest position, the root carries both.
    #[test]
    fn skin_joints_animate_their_labels() {
        let (json, bin) = crate::gltf::skinned_fixture();
        let sk = read(json.as_bytes(), |_| Ok(bin.clone())).unwrap();
        assert_eq!(
            sk.bones
                .iter()
                .map(|b| (b.node, b.labels.clone()))
                .collect::<Vec<_>>(),
            [(1, vec![2]), (0, vec![1, 2])]
        );
        assert_eq!(sk.bones[0].pivot, [0.0, -128.0, 0.0]);
        #[rustfmt::skip]
        let map = [8, 0, 2, 3, 1, 0, 2, 3, 1, 0, 1, 1, 1, 0, 2, 2, 2, 2, 2, 2, 1, 2, 1, 2, 1, 2];
        assert_eq!(sk.framemap().unwrap(), map);
        // Halfway: the arm turned 45 degrees about z (32 256ths) about its pivot, the root up 32 units.
        let f = sk.frame(9, &sk.animations["wave"], 0.5).unwrap();
        assert_eq!(f[3..11], [2, 4, 0, 0, 0, 0, 0, 2]);
        let mut at = 11;
        let mut smart = || {
            let b = f[at];
            at += if b < 128 { 1 } else { 2 };
            if b < 128 {
                i32::from(b) - 64
            } else {
                i32::from(u16::from_be_bytes([b, f[at - 1]])) - 49152
            }
        };
        // Arm origin y, arm roll, root translate y (OSRS y is down).
        assert_eq!([smart(), smart(), smart()], [-128, 32, -32]);
    }

    #[test]
    fn rotations_decompose_in_the_clients_order() {
        // yaw(Y) * pitch(X) * roll(Z) with the client's matrices.
        let (a, b, g) = (0.3_f64, -1.1_f64, 2.0_f64);
        let rx = [
            [1.0, 0.0, 0.0],
            [0.0, a.cos(), -a.sin()],
            [0.0, a.sin(), a.cos()],
        ];
        let ry = [
            [b.cos(), 0.0, b.sin()],
            [0.0, 1.0, 0.0],
            [-b.sin(), 0.0, b.cos()],
        ];
        let rz = [
            [g.cos(), g.sin(), 0.0],
            [-g.sin(), g.cos(), 0.0],
            [0.0, 0.0, 1.0],
        ];
        let mm = |x: [[f64; 3]; 3], y: [[f64; 3]; 3]| -> [[f64; 3]; 3] {
            std::array::from_fn(|r| {
                std::array::from_fn(|c| (0..3).map(|k| x[r][k] * y[k][c]).sum())
            })
        };
        let rot = mm(mm(ry, rx), rz);
        assert!(((-rot[1][2]).asin() - a).abs() < 1e-9);
        assert!((rot[0][2].atan2(rot[2][2]) - b).abs() < 1e-9);
        assert!(((-rot[1][0]).atan2(rot[1][1]) - g).abs() < 1e-9);
        let pi = std::f64::consts::PI;
        assert_eq!(
            [turn(pi), turn(-0.5 * pi), turn(0.25 * pi)],
            [-128, -64, 32]
        );
        let m = local(
            &serde_json::json!({ "translation": [1, 2, 3], "rotation": [0.2, 0.4, 0.1, 0.89], "scale": [2, 2, 2] }),
        );
        let id = mul(&m, &inverse(&m));
        assert!(id.iter().zip(IDENTITY).all(|(a, b)| (a - b).abs() < 1e-9));
    }
}
