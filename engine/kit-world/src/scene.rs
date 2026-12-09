//! Collision built from cache terrain and loc files: the client's `SceneBuilder.buildScene`
//! collision path (`NO_MODELS`), encoded as the v2 collision file.

use alloc::vec;
use alloc::vec::Vec;

use crate::flag::{FLOOR, FLOOR_DECORATION};

const BORDER: i32 = 6;
const SIZE: i32 = 64 + BORDER * 2;
const LEVELS: usize = 4;

/// The loc type fields collision reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocShape {
    pub size_x: i32,
    pub size_y: i32,
    pub clip_type: i32,
    pub blocks_projectile: bool,
}

/// Loc shapes (`LocModelType`).
pub mod shape {
    pub const WALL: i32 = 0;
    pub const WALL_TRI_CORNER: i32 = 1;
    pub const WALL_CORNER: i32 = 2;
    pub const WALL_RECT_CORNER: i32 = 3;
    pub const WALL_DIAGONAL: i32 = 9;
    pub const NORMAL: i32 = 10;
    pub const NORMAL_DIAGONAL: i32 = 11;
    pub const FLOOR_DECORATION: i32 = 22;
    /// The highest shape the cache format has.
    pub const MAX: i32 = FLOOR_DECORATION;
}

/// A scene-local coordinate inside the built scene, off its one-tile edge.
pub fn in_scene_interior(local: impl Into<i64>) -> bool {
    (1..103).contains(&local.into())
}

/// Where the builder gets its inputs. `None` means the file is missing (or failed to decrypt).
pub trait SceneSource {
    fn terrain(&mut self, map_x: i32, map_y: i32) -> Option<Vec<u8>>;
    fn locs(&mut self, map_x: i32, map_y: i32) -> Option<Vec<u8>>;
    fn loc_type(&mut self, id: u32) -> LocShape;
}

/// One plane of collision flags, `x + y * size` like `CollisionMap`.
struct CollisionPlane {
    size: i32,
    flags: Vec<i32>,
}

impl CollisionPlane {
    fn new(size: i32) -> Self {
        let mut flags = vec![0; (size * size) as usize];
        for x in 0..size {
            for y in 0..size {
                if x == 0 || y == 0 || x >= size - 5 || y >= size - 5 {
                    flags[(x + y * size) as usize] = 0xff_ffff;
                }
            }
        }
        Self { size, flags }
    }

    fn get(&self, x: i32, y: i32) -> i32 {
        self.flags[(x + y * self.size) as usize]
    }

    fn set(&mut self, x: i32, y: i32, v: i32) {
        self.flags[(x + y * self.size) as usize] = v;
    }

    /// Typed-array semantics: an index outside the plane is ignored, one in range may wrap rows.
    fn or(&mut self, x: i32, y: i32, v: i32) {
        let i = x + y * self.size;
        if i >= 0
            && let Some(f) = self.flags.get_mut(i as usize)
        {
            *f |= v;
        }
    }

    fn add_loc(&mut self, x: i32, y: i32, size_x: i32, size_y: i32, blocks_projectile: bool) {
        let flag = 0x100 | if blocks_projectile { 0x20000 } else { 0 };
        for fx in x.max(0)..(x + size_x).min(self.size) {
            for fy in y.max(0)..(y + size_y).min(self.size) {
                self.or(fx, fy, flag);
            }
        }
    }

    /// `CollisionMap.addWall`: movement flags, then the same shape shifted to projectile bits.
    fn add_wall(&mut self, x: i32, y: i32, shape: i32, rotation: i32, blocks_projectile: bool) {
        let marks: &[(i32, i32, i32)] = match (shape, rotation) {
            (shape::WALL, 0) => &[(0, 0, 128), (-1, 0, 8)],
            (shape::WALL, 1) => &[(0, 0, 2), (0, 1, 32)],
            (shape::WALL, 2) => &[(0, 0, 8), (1, 0, 128)],
            (shape::WALL, 3) => &[(0, 0, 32), (0, -1, 2)],
            (shape::WALL_TRI_CORNER | shape::WALL_RECT_CORNER, 0) => &[(0, 0, 1), (-1, 1, 16)],
            (shape::WALL_TRI_CORNER | shape::WALL_RECT_CORNER, 1) => &[(0, 0, 4), (1, 1, 64)],
            (shape::WALL_TRI_CORNER | shape::WALL_RECT_CORNER, 2) => &[(0, 0, 16), (1, -1, 1)],
            (shape::WALL_TRI_CORNER | shape::WALL_RECT_CORNER, 3) => &[(0, 0, 64), (-1, -1, 4)],
            (shape::WALL_CORNER, 0) => &[(0, 0, 130), (-1, 0, 8), (0, 1, 32)],
            (shape::WALL_CORNER, 1) => &[(0, 0, 10), (0, 1, 32), (1, 0, 128)],
            (shape::WALL_CORNER, 2) => &[(0, 0, 40), (1, 0, 128), (0, -1, 2)],
            (shape::WALL_CORNER, 3) => &[(0, 0, 160), (0, -1, 2), (-1, 0, 8)],
            _ => &[],
        };
        for &(dx, dy, f) in marks {
            self.or(x + dx, y + dy, f);
        }
        if blocks_projectile {
            for &(dx, dy, f) in marks {
                self.or(x + dx, y + dy, f << 9);
            }
        }
    }
}

struct Scene {
    collision: [CollisionPlane; LEVELS],
    /// `[level][x * SIZE + y]`
    render_flags: [Vec<u8>; LEVELS],
}

impl Scene {
    fn flags(&self, level: usize, x: i32, y: i32) -> u8 {
        self.render_flags[level][(x * self.collision[0].size + y) as usize]
    }
}

/// Build the collision file the server writes for map square `(map_x, map_y)`.
/// `None` where the server's scene build throws (a loc placed above plane 3).
pub fn build_collision_file(map_x: i32, map_y: i32, src: &mut dyn SceneSource) -> Option<Vec<u8>> {
    let (base_x, base_y) = (map_x * 64 - BORDER, map_y * 64 - BORDER);
    let mut scene = Scene {
        collision: core::array::from_fn(|_| CollisionPlane::new(SIZE)),
        render_flags: core::array::from_fn(|_| vec![0; (SIZE * SIZE) as usize]),
    };
    // Map squares below 0 do not exist.
    let squares = |base: i32| base.div_euclid(64).max(0)..(base + SIZE + 63).div_euclid(64);

    for mx in squares(base_x) {
        for my in squares(base_y) {
            if let Some(data) = src.terrain(mx, my) {
                decode_terrain(&mut scene, &data, mx * 64 - base_x, my * 64 - base_y);
            }
        }
    }
    for mx in squares(base_x) {
        for my in squares(base_y) {
            if let Some(data) = src.locs(mx, my) {
                decode_locs(&mut scene, &data, mx * 64 - base_x, my * 64 - base_y, src)?;
            }
        }
    }

    // Floor collision before bridge demotion, as the OSRS client orders it.
    for level in 0..LEVELS {
        for x in 0..SIZE {
            for y in 0..SIZE {
                if scene.flags(level, x, y) & 1 == 1 {
                    let target = level as i32 - i32::from(scene.flags(1, x, y) & 2 == 2);
                    if target >= 0 {
                        scene.collision[target as usize].or(x, y, FLOOR);
                    }
                }
            }
        }
    }
    apply_bridge_links(&mut scene);
    Some(encode(&scene, map_x, map_y, base_x, base_y))
}

/// Build a 13-by-13 chunk scene in destination coordinates. Missing or malformed
/// source terrain and missing loc archives leave the affected chunks blocked.
/// Terrain and locs are rotated before destination bridge links are applied.
pub fn build_instance_collision(
    base: (i32, i32),
    template: &[Vec<Vec<i64>>],
    src: &mut dyn SceneSource,
) -> Option<crate::ViewCollision> {
    use alloc::collections::BTreeMap;
    const SIDE: i32 = 104;
    base.0.checked_add(SIDE - 1)?;
    base.1.checked_add(SIDE - 1)?;
    let mut scene = Scene {
        collision: core::array::from_fn(|_| CollisionPlane {
            size: SIDE,
            flags: vec![0; (SIDE * SIDE) as usize],
        }),
        render_flags: core::array::from_fn(|_| vec![0; (SIDE * SIDE) as usize]),
    };
    let mut loaded = [const { Vec::new() }; LEVELS];
    for plane in &mut loaded {
        plane.resize((SIDE * SIDE) as usize, false);
    }
    let mut sources = BTreeMap::new();
    for (level, rows) in template.iter().take(LEVELS).enumerate() {
        for (cx, row) in rows.iter().take(13).enumerate() {
            for (cy, &chunk) in row.iter().take(13).enumerate() {
                if !(0..=0x3ffffff).contains(&chunk) {
                    continue;
                }
                let (plane, sx, sy, rotation) = (
                    ((chunk >> 24) & 3) as usize,
                    ((chunk >> 14) & 0x3ff) as i32,
                    ((chunk >> 3) & 0x7ff) as i32,
                    ((chunk >> 1) & 3) as i32,
                );
                let source = sources.entry((sx / 8, sy / 8)).or_insert_with(|| {
                    let terrain = terrain_render_flags(&src.terrain(sx / 8, sy / 8)?)?;
                    let mut locs = Vec::new();
                    decode_placements(&src.locs(sx / 8, sy / 8)?, &mut locs)?;
                    Some((terrain, locs))
                });
                let Some((terrain, locs)) = source else {
                    continue;
                };
                for lx in 0..8 {
                    for ly in 0..8 {
                        let (rx, ry) = rotate_chunk_anchor(lx, ly, 1, 1, rotation);
                        let (x, y) = (cx as i32 * 8 + rx, cy as i32 * 8 + ry);
                        let i = (x * SIDE + y) as usize;
                        scene.render_flags[level][i] = terrain
                            [plane * 4096 + ((sx % 8 * 8 + lx) * 64 + sy % 8 * 8 + ly) as usize];
                        loaded[level][i] = true;
                    }
                }
                for &p in locs
                    .iter()
                    .filter(|p| p.level == plane as i32 && p.x / 8 == sx % 8 && p.y / 8 == sy % 8)
                {
                    if p.id <= 0 {
                        continue;
                    }
                    let t = src.loc_type(p.id as u32);
                    let (w, h) = if p.rotation & 1 == 0 {
                        (t.size_x.max(1), t.size_y.max(1))
                    } else {
                        (t.size_y.max(1), t.size_x.max(1))
                    };
                    let (rx, ry) = rotate_chunk_anchor(p.x & 7, p.y & 7, w, h, rotation);
                    let (x, y) = (cx as i32 * 8 + rx, cy as i32 * 8 + ry);
                    if in_scene_interior(x) && in_scene_interior(y) {
                        paint_placement(
                            &mut scene,
                            LocPlacement {
                                x,
                                y,
                                level: level as i32,
                                rotation: (p.rotation + rotation) & 3,
                                ..p
                            },
                            src,
                        );
                    }
                }
            }
        }
    }
    for level in 0..LEVELS {
        for x in 0..SIDE {
            for y in 0..SIDE {
                if scene.flags(level, x, y) & 1 != 0 {
                    let target = level as i32 - i32::from(scene.flags(1, x, y) & 2 != 0);
                    if target >= 0 {
                        scene.collision[target as usize].or(x, y, FLOOR);
                    }
                }
            }
        }
    }
    apply_bridge_links(&mut scene);
    let mut view = crate::ViewCollision::default();
    for x in 0..SIDE {
        for y in 0..SIDE {
            let bridge = scene.flags(1, x, y) & 2 != 0;
            let (wx, wy) = (base.0 + x, base.1 + y);
            if bridge {
                view.bridges.insert((wx, wy));
            }
            for (level, collision) in scene.collision.iter().enumerate().take(LEVELS) {
                let source_level = level + usize::from(bridge);
                let available = source_level < LEVELS
                    && loaded[source_level][(x * SIDE + y) as usize]
                    && in_scene_interior(x)
                    && in_scene_interior(y);
                view.tiles.insert(
                    (level as i32, wx, wy),
                    if available { collision.get(x, y) } else { -1 },
                );
            }
        }
    }
    Some(view)
}

/// Rotate an oriented rectangular footprint's anchor within an eight-tile chunk.
pub fn rotate_chunk_anchor(x: i32, y: i32, width: i32, height: i32, rotation: i32) -> (i32, i32) {
    match rotation & 3 {
        1 => (y, 7 - x - (width - 1)),
        2 => (7 - x - (width - 1), 7 - y - (height - 1)),
        3 => (7 - y - (height - 1), x),
        _ => (x, y),
    }
}

fn terrain_render_flags(data: &[u8]) -> Option<Vec<u8>> {
    let mut r = Reader { data, pos: 0 };
    let mut flags = vec![0; LEVELS * 64 * 64];
    for flag in &mut flags {
        loop {
            match r.u16()? {
                0 => break,
                1 => {
                    r.u8()?;
                    break;
                }
                2..=49 => {
                    r.u16()?;
                }
                v @ 50..=81 => *flag = (v - 49) as u8,
                _ => {}
            }
        }
    }
    Some(flags)
}

fn decode_terrain(scene: &mut Scene, data: &[u8], off_x: i32, off_y: i32) {
    let mut r = Reader { data, pos: 0 };
    let _ = (|| -> Option<()> {
        for flags in scene.render_flags.iter_mut().take(LEVELS) {
            for x in 0..64 {
                for y in 0..64 {
                    let (sx, sy) = (x + off_x, y + off_y);
                    let inside = (0..SIZE).contains(&sx) && (0..SIZE).contains(&sy);
                    if inside {
                        flags[(sx * SIZE + sy) as usize] = 0;
                    }
                    loop {
                        let v = r.u16()?;
                        match v {
                            0 => break,
                            1 => {
                                r.u8()?;
                                break;
                            }
                            2..=49 => {
                                r.u16()?;
                            }
                            50..=81 if inside => {
                                flags[(sx * SIZE + sy) as usize] = (v - 49) as u8;
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        Some(())
    })();
}

/// A tile's floor overlay: its config id, and the shape and rotation it cuts the tile with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Floor {
    pub overlay: Option<u16>,
    pub shape: u8,
    pub rotation: u8,
}

/// Level 0's floors in a terrain file, indexed `x * 64 + y`; empty when it does not parse.
pub fn floors(terrain: &[u8]) -> Vec<Floor> {
    let mut r = Reader {
        data: terrain,
        pos: 0,
    };
    let mut out = Vec::with_capacity(64 * 64);
    for _ in 0..64 * 64 {
        let mut floor = Floor::default();
        loop {
            let Some(v) = r.u16() else {
                return Vec::new();
            };
            match v {
                0 => break,
                1 => {
                    if r.u8().is_none() {
                        return Vec::new();
                    }
                    break;
                }
                2..=49 => {
                    let Some(id) = r.u16() else {
                        return Vec::new();
                    };
                    let code = (v - 2) as u8;
                    floor = Floor {
                        overlay: id.checked_sub(1),
                        shape: code / 4,
                        rotation: code & 3,
                    };
                }
                _ => {}
            }
        }
        out.push(floor);
    }
    out
}

/// The underlay (uncovered) triangles of a tile an overlay cuts with `shape` and `rotation`,
/// in fine units (128 a tile) from its south-west corner: the client's `SceneTileModel`
/// faces for model shape `shape + 1`.
pub fn underlay_triangles(shape: u8, rotation: u8) -> Vec<[(i32, i32); 3]> {
    const VERTICES: [&[u8]; 13] = [
        &[1, 3, 5, 7],
        &[1, 3, 5, 7],
        &[1, 3, 5, 7],
        &[1, 3, 5, 7, 6],
        &[1, 3, 5, 7, 6],
        &[1, 3, 5, 7, 6],
        &[1, 3, 5, 7, 6],
        &[1, 3, 5, 7, 2, 6],
        &[1, 3, 5, 7, 2, 8],
        &[1, 3, 5, 7, 2, 8],
        &[1, 3, 5, 7, 11, 12],
        &[1, 3, 5, 7, 11, 12],
        &[1, 3, 5, 7, 13, 14],
    ];
    // Per face: overlay (1) or underlay (0), then three vertex positions.
    const FACES: [&[u8]; 13] = [
        &[0, 1, 2, 3, 0, 0, 1, 3],
        &[1, 1, 2, 3, 1, 0, 1, 3],
        &[0, 1, 2, 3, 1, 0, 1, 3],
        &[0, 0, 1, 2, 0, 0, 2, 4, 1, 0, 4, 3],
        &[0, 0, 1, 4, 0, 0, 4, 3, 1, 1, 2, 4],
        &[0, 0, 4, 3, 1, 0, 1, 2, 1, 0, 2, 4],
        &[0, 1, 2, 4, 1, 0, 1, 4, 1, 0, 4, 3],
        &[0, 4, 1, 2, 0, 4, 2, 5, 1, 0, 4, 5, 1, 0, 5, 3],
        &[0, 4, 1, 2, 0, 4, 2, 3, 0, 4, 3, 5, 1, 0, 4, 5],
        &[0, 0, 4, 5, 1, 4, 1, 2, 1, 4, 2, 3, 1, 4, 3, 5],
        &[
            0, 0, 1, 5, 0, 1, 4, 5, 0, 1, 2, 4, 1, 0, 5, 3, 1, 5, 4, 3, 1, 4, 2, 3,
        ],
        &[
            1, 0, 1, 5, 1, 1, 4, 5, 1, 1, 2, 4, 0, 0, 5, 3, 0, 5, 4, 3, 0, 4, 2, 3,
        ],
        &[
            1, 0, 5, 4, 1, 0, 1, 5, 0, 0, 4, 3, 0, 4, 5, 3, 0, 5, 2, 3, 0, 1, 2, 5,
        ],
    ];
    // Vertex 1 to 16 in quarter tiles: corners and edge midpoints, then two inner diamonds.
    const AT: [(i32, i32); 16] = [
        (0, 0),
        (2, 0),
        (4, 0),
        (4, 2),
        (4, 4),
        (2, 4),
        (0, 4),
        (0, 2),
        (2, 1),
        (3, 2),
        (2, 3),
        (1, 2),
        (1, 1),
        (3, 1),
        (3, 3),
        (1, 3),
    ];
    let model = usize::from(shape) + 1;
    let (Some(vertices), Some(faces)) = (VERTICES.get(model), FACES.get(model)) else {
        return Vec::new();
    };
    let r = rotation & 3;
    let point = |v: u8| {
        let v = match v {
            2 | 4 | 6 | 8 => (v.wrapping_sub(2 * r + 1) & 7) + 1,
            9..=12 => ((v - 9).wrapping_sub(r) & 3) + 9,
            13..=16 => ((v - 13).wrapping_sub(r) & 3) + 13,
            _ => v,
        };
        let (x, z) = AT[usize::from(v) - 1];
        (x * 32, z * 32)
    };
    let at = |i: u8| {
        let i = if i < 4 { i.wrapping_sub(r) & 3 } else { i };
        point(vertices[usize::from(i)])
    };
    (faces.as_chunks::<4>().0.iter())
        .filter(|f| f[0] == 0)
        .map(|f| [at(f[1]), at(f[2]), at(f[3])])
        .collect()
}

/// One loc as a map square's loc file places it; `x`/`y` are 0..63 within the square.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocPlacement {
    pub id: i32,
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub shape: i32,
    pub rotation: i32,
}

/// Every placement in a loc file, in file order. A short buffer keeps what was read.
pub fn loc_placements(data: &[u8]) -> Vec<LocPlacement> {
    let mut out = Vec::new();
    let _ = decode_placements(data, &mut out);
    out
}

fn decode_placements(data: &[u8], out: &mut Vec<LocPlacement>) -> Option<()> {
    let mut r = Reader { data, pos: 0 };
    let mut id: i32 = -1;
    loop {
        let delta = r.smart3()?;
        if delta == 0 {
            return Some(());
        }
        id = id.checked_add(delta)?;
        let mut pos: i32 = 0;
        loop {
            let pos_delta = r.smart()?;
            if pos_delta == 0 {
                break;
            }
            pos = pos.checked_add(pos_delta - 1)?;
            let attributes = r.u8()?;
            out.push(LocPlacement {
                id,
                x: (pos >> 6) & 0x3f,
                y: pos & 0x3f,
                level: pos >> 12,
                shape: i32::from(attributes >> 2),
                rotation: i32::from(attributes & 3),
            });
        }
    }
}

fn decode_locs(
    scene: &mut Scene,
    data: &[u8],
    off_x: i32,
    off_y: i32,
    src: &mut dyn SceneSource,
) -> Option<()> {
    // A bad plane aborts the scene.
    for p in loc_placements(data) {
        let (sx, sy, level, id) = (p.x + off_x, p.y + off_y, p.level, p.id);
        if sx <= 0 || sy <= 0 || sx >= SIZE - 1 || sy >= SIZE - 1 || id <= 0 {
            continue;
        }
        if level >= LEVELS as i32 {
            return None;
        }
        paint_placement(scene, LocPlacement { x: sx, y: sy, ..p }, src);
    }
    Some(())
}

fn paint_placement(scene: &mut Scene, p: LocPlacement, src: &mut dyn SceneSource) {
    let (sx, sy, level, id) = (p.x, p.y, p.level, p.id);
    let (shape, rotation) = (p.shape, p.rotation);
    let t = src.loc_type(id as u32);
    let (size_x, size_y) = if rotation & 1 == 1 {
        (t.size_y, t.size_x)
    } else {
        (t.size_x, t.size_y)
    };
    let map = &mut scene.collision[level as usize];
    match shape {
        shape::FLOOR_DECORATION if t.clip_type == 1 => map.or(sx, sy, FLOOR_DECORATION),
        shape::NORMAL | shape::NORMAL_DIAGONAL | shape::WALL_DIAGONAL if t.clip_type != 0 => {
            map.add_loc(sx, sy, size_x, size_y, t.blocks_projectile)
        }
        shape::WALL..=shape::WALL_RECT_CORNER if t.clip_type != 0 => {
            map.add_wall(sx, sy, shape, rotation, t.blocks_projectile)
        }
        _ => {}
    }
}

/// Neighbor offsets and wall bits copied from plane one beside a bridge column.
pub(crate) const BRIDGE_NEIGHBOR_WALLS: [(i32, i32, i32); 4] = [
    (-1, 0, 0x8 | 0x1000 | 0x200_0000),
    (1, 0, 0x80 | 0x10000 | 0x2000_0000),
    (0, -1, 0x2 | 0x400 | 0x80_0000),
    (0, 1, 0x20 | 0x4000 | 0x800_0000),
];

/// `Scene.applyBridgeLinks`: bridge columns shift collision down a plane, keeping each
/// plane's floor bit, then plane 0 picks up the wall edges of neighbouring non-bridge tiles.
fn apply_bridge_links(scene: &mut Scene) {
    let size = scene.collision[0].size;
    let bridge = |s: &Scene, x: i32, y: i32| s.flags(1, x, y) & 2 == 2;
    for x in 0..size {
        for y in 0..size {
            if !bridge(scene, x, y) {
                continue;
            }
            let c = &mut scene.collision;
            let (c1, c2, c3) = (c[1].get(x, y), c[2].get(x, y), c[3].get(x, y));
            let floor0 = c[0].get(x, y) & FLOOR;
            c[0].set(x, y, (c1 & !FLOOR) | floor0);
            c[1].set(x, y, (c2 & !FLOOR) | (c1 & FLOOR));
            c[2].set(x, y, (c3 & !FLOOR) | (c2 & FLOOR));
            c[3].set(x, y, c3 & FLOOR);
        }
    }
    for x in 0..size {
        for y in 0..size {
            if !bridge(scene, x, y) {
                continue;
            }
            for (dx, dy, mask) in BRIDGE_NEIGHBOR_WALLS {
                let (nx, ny) = (x + dx, y + dy);
                if (0..size).contains(&nx) && (0..size).contains(&ny) && !bridge(scene, nx, ny) {
                    let walls = scene.collision[1].get(nx, ny) & mask;
                    if walls != 0 {
                        scene.collision[0].or(nx, ny, walls);
                    }
                }
            }
        }
    }
}

fn encode(scene: &Scene, map_x: i32, map_y: i32, base_x: i32, base_y: i32) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&[2, BORDER as u8]);
    out.extend_from_slice(&(SIZE as u16).to_le_bytes());
    out.extend_from_slice(&[LEVELS as u8, 0]);
    out.extend_from_slice(&(map_x as u16).to_le_bytes());
    out.extend_from_slice(&(map_y as u16).to_le_bytes());
    out.extend_from_slice(&base_x.to_le_bytes());
    out.extend_from_slice(&base_y.to_le_bytes());
    out.extend_from_slice(&(SIZE as u16).to_le_bytes());
    out.extend_from_slice(&(BORDER as u16).to_le_bytes());
    out.extend_from_slice(&[0, 0]);
    for plane in &scene.collision {
        out.extend_from_slice(&(plane.size as u16).to_le_bytes());
        out.extend_from_slice(&(plane.size as u16).to_le_bytes());
        out.extend_from_slice(&(plane.flags.len() as u32).to_le_bytes());
        for f in &plane.flags {
            out.extend_from_slice(&f.to_le_bytes());
        }
    }
    let tiles = (SIZE * SIZE) as usize;
    let len = tiles.div_ceil(8);
    out.extend_from_slice(&(len as u32).to_le_bytes());
    let bitset = |test: &dyn Fn(usize) -> bool| {
        let mut bits = vec![0u8; len];
        for i in (0..tiles).filter(|&i| test(i)) {
            bits[i >> 3] |= 1 << (i & 7);
        }
        bits
    };
    out.extend(bitset(&|i| scene.render_flags[1][i] & 2 != 0));
    for flags in scene.render_flags.iter().take(LEVELS) {
        out.extend(bitset(&|i| flags[i] & 8 != 0));
    }
    out
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn u8(&mut self) -> Option<u8> {
        let b = *self.data.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    fn u16(&mut self) -> Option<u16> {
        Some(u16::from(self.u8()?) << 8 | u16::from(self.u8()?))
    }

    fn smart(&mut self) -> Option<i32> {
        if *self.data.get(self.pos)? < 128 {
            self.u8().map(i32::from)
        } else {
            self.u16().map(|v| i32::from(v) - 0x8000)
        }
    }

    fn smart3(&mut self) -> Option<i32> {
        let mut total: i32 = 0;
        let mut v = self.smart()?;
        while v == 32767 {
            total = total.checked_add(32767)?;
            v = self.smart()?;
        }
        total.checked_add(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(t: &[(i32, i32); 3]) -> i32 {
        let [(ax, ay), (bx, by), (cx, cy)] = *t;
        ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)).abs()
    }

    #[test]
    fn an_overlay_shape_leaves_its_underlay_uncovered() {
        assert!(underlay_triangles(0, 0).is_empty(), "a full overlay");
        // Shape 1 is a diagonal half, turning with its rotation.
        let half = underlay_triangles(1, 0);
        assert_eq!(half.iter().map(area).sum::<i32>(), 128 * 128 / 2 * 2);
        assert_ne!(half, underlay_triangles(1, 1));
        for shape in 0..12 {
            for r in 0..4 {
                let a: i32 = underlay_triangles(shape, r).iter().map(area).sum();
                assert_eq!(
                    a,
                    underlay_triangles(shape, 0).iter().map(area).sum::<i32>()
                );
            }
        }
    }

    #[test]
    fn floors_read_level_zero_overlays() {
        // Tile 0: overlay 5 (stored 6) with shape 2, rotation 1, then a height; the rest flat.
        let mut t = vec![0, 2 + 2 * 4 + 1, 0, 6, 0, 1, 7];
        t.extend(core::iter::repeat_n(0u8, (64 * 64 - 1) * 2));
        let f = floors(&t);
        let want = Floor {
            overlay: Some(5),
            shape: 2,
            rotation: 1,
        };
        assert_eq!((f.len(), f[0], f[1]), (64 * 64, want, Floor::default()));
    }
}
