//! [`Definitions`]: the typed view of an [`AssetSource`] the engine reads.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;
use std::sync::OnceLock;

use crate::{
    AssetSource, Dat2Cache, EnumType, LocType, NpcType, ObjType, StructType, VarbitType,
    config_group,
};

/// Obj, loc, npc, enum, struct and varbit types and map squares over any [`AssetSource`].
/// The bulk tables (every obj, npc and loc) decode once and are shared by every reader.
pub struct Definitions {
    src: Box<dyn AssetSource>,
    objs: OnceLock<Vec<(u32, ObjType)>>,
    npcs: OnceLock<BTreeMap<u32, NpcType>>,
    locs: OnceLock<BTreeMap<u32, LocType>>,
    varbits: OnceLock<BTreeMap<u32, VarbitType>>,
    loc_extent: OnceLock<i32>,
    db_rows: OnceLock<io::Result<BTreeMap<u32, crate::DbRow>>>,
    db_tables: OnceLock<io::Result<BTreeMap<u32, crate::DbTable>>>,
}

impl Definitions {
    pub fn new(src: impl AssetSource + 'static) -> Self {
        Self {
            src: Box::new(src),
            objs: OnceLock::new(),
            npcs: OnceLock::new(),
            locs: OnceLock::new(),
            varbits: OnceLock::new(),
            loc_extent: OnceLock::new(),
            db_rows: OnceLock::new(),
            db_tables: OnceLock::new(),
        }
    }

    /// The default dat2 cache under `caches_root` (see [`Dat2Cache::open_default`]).
    pub fn open_dat2(caches_root: &Path) -> io::Result<Self> {
        Dat2Cache::open_default(caches_root).map(Self::new)
    }

    pub fn source(&self) -> &dyn AssetSource {
        self.src.as_ref()
    }

    /// An obj with its cert, bought and placeholder links resolved.
    pub fn obj(&self, id: u32) -> io::Result<ObjType> {
        ObjType::load(self.source(), id)
    }

    /// Every obj that loads, by id.
    pub fn objs(&self) -> &[(u32, ObjType)] {
        self.objs.get_or_init(|| {
            let ids = self.src.configs(config_group::OBJ).unwrap_or_default();
            ids.keys()
                .filter_map(|&id| Some((id, self.obj(id).ok()?)))
                .collect()
        })
    }

    /// Every npc type, empty when the source has none.
    pub fn npcs(&self) -> &BTreeMap<u32, NpcType> {
        self.npcs
            .get_or_init(|| decode_all(self.source(), config_group::NPC, NpcType::decode))
    }

    pub fn loc(&self, id: u32) -> io::Result<Option<LocType>> {
        Ok(self
            .src
            .config(config_group::LOC, id)?
            .map(|b| LocType::decode(Some(&b))))
    }

    /// Every loc type; a missing id reads as `LocType::decode(None)`.
    pub fn locs(&self) -> &BTreeMap<u32, LocType> {
        self.locs
            .get_or_init(|| decode_all(self.source(), config_group::LOC, LocType::decode))
    }

    pub fn enum_type(&self, id: u32) -> io::Result<Option<EnumType>> {
        EnumType::load(self.source(), id)
    }

    pub fn struct_type(&self, id: u32) -> io::Result<Option<StructType>> {
        StructType::load(self.source(), id)
    }

    /// Database rows, decoded once. A malformed entry fails the load rather than
    /// exposing a silently incomplete dataset to content.
    pub fn db_rows(&self) -> io::Result<&BTreeMap<u32, crate::DbRow>> {
        cached_database(
            &self.db_rows,
            self.source(),
            config_group::DBROW,
            crate::DbRow::decode,
        )
    }

    pub fn db_tables(&self) -> io::Result<&BTreeMap<u32, crate::DbTable>> {
        cached_database(
            &self.db_tables,
            self.source(),
            config_group::DBTABLE,
            crate::DbTable::decode,
        )
    }

    pub fn varbit(&self, id: u32) -> io::Result<Option<VarbitType>> {
        VarbitType::load(self.source(), id)
    }

    /// Every valid packed-field definition, decoded once for simulation and tools.
    pub fn varbits(&self) -> &BTreeMap<u32, VarbitType> {
        self.varbits.get_or_init(|| {
            self.src
                .configs(config_group::VARBIT)
                .unwrap_or_default()
                .into_iter()
                .filter_map(|(id, bytes)| {
                    let field = VarbitType::decode(Some(&bytes))?;
                    (field.start_bit <= field.end_bit && field.end_bit < 32).then_some((id, field))
                })
                .collect()
        })
    }

    /// The texture of overlay floor `id`, if it has one.
    pub fn overlay_texture(&self, id: u32) -> Option<u16> {
        let b = self.src.config(config_group::OVERLAY, id).ok()??;
        let (mut i, mut texture) = (0, None);
        while let Some(&op) = b.get(i) {
            i += 1;
            match op {
                0 => break,
                1 | 7 | 13 => i += 3,
                2 => {
                    texture = Some(u16::from(*b.get(i)?));
                    i += 1;
                }
                3 | 15 => {
                    let t = u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]);
                    if op == 3 {
                        texture = (t != u16::MAX).then_some(t);
                    }
                    i += 2;
                }
                6 => i += b.get(i..)?.iter().position(|&c| c == 0)? + 1,
                9 => i += 2,
                11 | 14 | 16 => i += 1,
                5 | 8 | 10 | 12 => {}
                _ => break,
            }
        }
        texture
    }

    pub fn map_terrain(&self, map_x: u32, map_y: u32) -> Option<Vec<u8>> {
        self.src.map_terrain(map_x, map_y).ok().flatten()
    }

    /// Maximum cache footprint dimension, decoded once for bounded spatial queries.
    pub fn max_loc_extent(&self) -> i32 {
        *self.loc_extent.get_or_init(|| {
            self.locs()
                .values()
                .map(|loc| i32::from(loc.size_x.max(loc.size_y)))
                .max()
                .unwrap_or(1)
                .max(1)
        })
    }

    pub fn map_locs(&self, map_x: u32, map_y: u32) -> Option<Vec<u8>> {
        self.src.map_locs(map_x, map_y).ok().flatten()
    }
}

fn cached_database<'a, T>(
    cache: &'a OnceLock<io::Result<BTreeMap<u32, T>>>,
    source: &dyn AssetSource,
    group: u32,
    decode: fn(&[u8]) -> io::Result<T>,
) -> io::Result<&'a BTreeMap<u32, T>> {
    cache
        .get_or_init(|| {
            source
                .configs(group)?
                .into_iter()
                .map(|(id, bytes)| {
                    decode(&bytes).map(|value| (id, value)).map_err(|e| {
                        io::Error::new(e.kind(), format!("config group {group} entry {id}: {e}"))
                    })
                })
                .collect()
        })
        .as_ref()
        .map_err(|e| io::Error::new(e.kind(), e.to_string()))
}

fn decode_all<T>(
    src: &dyn AssetSource,
    group: u32,
    decode: fn(Option<&[u8]>) -> T,
) -> BTreeMap<u32, T> {
    src.configs(group)
        .unwrap_or_default()
        .iter()
        .map(|(&id, b)| (id, decode(Some(b))))
        .collect()
}

/// An in-memory [`AssetSource`], for tests and tools that build assets without dat2 files.
#[derive(Default)]
pub struct MemSource {
    /// Config entries by group, then id.
    pub configs: BTreeMap<u32, BTreeMap<u32, Vec<u8>>>,
    pub terrain: BTreeMap<(u32, u32), Vec<u8>>,
    pub locs: BTreeMap<(u32, u32), Vec<u8>>,
}

impl AssetSource for MemSource {
    fn config(&self, group: u32, id: u32) -> io::Result<Option<Vec<u8>>> {
        Ok(self.configs.get(&group).and_then(|g| g.get(&id)).cloned())
    }

    fn configs(&self, group: u32) -> io::Result<BTreeMap<u32, Vec<u8>>> {
        Ok(self.configs.get(&group).cloned().unwrap_or_default())
    }

    fn map_terrain(&self, map_x: u32, map_y: u32) -> io::Result<Option<Vec<u8>>> {
        Ok(self.terrain.get(&(map_x, map_y)).cloned())
    }

    fn map_locs(&self, map_x: u32, map_y: u32) -> io::Result<Option<Vec<u8>>> {
        Ok(self.locs.get(&(map_x, map_y)).cloned())
    }
}
