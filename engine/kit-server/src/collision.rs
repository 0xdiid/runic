//! Collision for the world: precomputed `{mx}_{my}.bin` files, or every map square built from
//! the game's cache the way `MapCollisionService` does.

use kit_cache::{Definitions, LocType};
use kit_world::{CollisionSquare, CollisionWorld, LocShape, SceneSource, build_collision_file};

struct Source<'a> {
    defs: &'a Definitions,
}

impl SceneSource for Source<'_> {
    fn terrain(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
        self.defs.map_terrain(x as u32, y as u32)
    }
    fn locs(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
        self.defs.map_locs(x as u32, y as u32)
    }
    fn loc_type(&mut self, id: u32) -> LocShape {
        let missing;
        let t = match self.defs.locs().get(&id) {
            Some(t) => t,
            None => {
                missing = LocType::decode(None);
                &missing
            }
        };
        LocShape {
            size_x: t.size_x.into(),
            size_y: t.size_y.into(),
            clip_type: t.clip_type.into(),
            blocks_projectile: t.blocks_projectile,
        }
    }
}

/// Every map square with terrain, built on all cores.
pub fn from_defs(defs: &Definitions) -> CollisionWorld {
    defs.locs();
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let columns: Vec<i32> = (0..128).collect();
    let squares: Vec<(i32, i32, Vec<u8>)> = std::thread::scope(|s| {
        let handles: Vec<_> = columns
            .chunks(128 / threads.min(128))
            .map(|xs| {
                s.spawn(move || {
                    let mut src = Source { defs };
                    let mut out = Vec::new();
                    for &mx in xs {
                        for my in 0..256 {
                            if src.terrain(mx, my).is_none() {
                                continue;
                            }
                            if let Some(file) = build_collision_file(mx, my, &mut src) {
                                out.push((mx, my, file));
                            }
                        }
                    }
                    out
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().expect("collision thread"))
            .collect()
    });
    eprintln!(
        "kit-server: built collision for {} map squares",
        squares.len()
    );
    let mut world = CollisionWorld::new();
    for (mx, my, file) in squares {
        if let Some(sq) = CollisionSquare::decode(&file) {
            world.insert(mx, my, sq);
        }
    }
    world
}
