//! The cache adapter: assets reach the engine only through [`AssetSource`], read as types
//! through [`Definitions`]. [`Dat2Cache`] reads the dat2 format, the only on-disk
//! implementation: a new game ships its own dat2 cache. [`MemSource`] holds assets in memory.

pub mod container;
mod db;
mod defs;
mod loc;
mod npc;
mod obj;
mod store;
pub mod table;

use std::collections::BTreeMap;
use std::io;
use std::path::Path;
use std::sync::Mutex;

pub use container::XteaKey;
pub use db::{DbColumn, DbColumnDefinition, DbRow, DbTable, DbValue};
pub use defs::{Definitions, MemSource};
pub use loc::LocType;
pub use npc::NpcType;
pub use obj::{EnumType, ObjType, Param, StructType, VarbitType};
use store::Store;
use table::ReferenceTable;

/// Config groups within the configs index.
pub mod config_group {
    pub const IDK: u32 = 3;
    pub const OVERLAY: u32 = 4;
    pub const ENUM: u32 = 8;
    pub const LOC: u32 = 6;
    pub const NPC: u32 = 9;
    pub const OBJ: u32 = 10;
    pub const SEQ: u32 = 12;
    pub const SPOTANIM: u32 = 13;
    pub const VARBIT: u32 = 14;
    pub const HITSPLAT: u32 = 32;
    pub const HEALTHBAR: u32 = 33;
    pub const STRUCT: u32 = 34;
    pub const DBROW: u32 = 38;
    pub const DBTABLE: u32 = 39;
}

/// The dat2 indices the engine reads, and the meta index of reference tables.
pub const CONFIGS_INDEX: u8 = 2;
pub const MAPS_INDEX: u8 = 5;
pub const BINARY_INDEX: u8 = 10;
pub const META_INDEX: u8 = 255;

/// What the engine needs from a game's assets. Every method returns `Ok(None)` for missing data.
pub trait AssetSource: Send + Sync {
    /// Raw bytes of config entry `id` in `group` (see [`config_group`]).
    fn config(&self, group: u32, id: u32) -> io::Result<Option<Vec<u8>>>;
    /// Every entry of a config group at once, for bulk loads.
    fn configs(&self, group: u32) -> io::Result<BTreeMap<u32, Vec<u8>>>;
    /// Raw terrain file of a 64x64 map square.
    fn map_terrain(&self, map_x: u32, map_y: u32) -> io::Result<Option<Vec<u8>>>;
    /// Raw loc file of a 64x64 map square, decrypted.
    fn map_locs(&self, map_x: u32, map_y: u32) -> io::Result<Option<Vec<u8>>>;
    /// The XTEA key of a map square's loc file, for clients that decrypt it themselves.
    fn map_key(&self, _map_x: u32, _map_y: u32) -> Option<XteaKey> {
        None
    }
    /// A named file of the binary index (`huffman`, ...).
    fn binary(&self, _name: &str) -> io::Result<Option<Vec<u8>>> {
        Ok(None)
    }
}

pub struct Dat2Cache {
    store: Store,
    configs: ReferenceTable,
    maps: ReferenceTable,
    xteas: BTreeMap<u32, XteaKey>,
    /// Config groups already split, so per-entry lookups do not decode the group each time.
    config_groups: Mutex<BTreeMap<u32, Vec<Vec<u8>>>>,
}

impl Dat2Cache {
    /// The raw container of `archive` in `index`, for a writer layering over this cache.
    pub fn raw(&self, index: u8, archive: u32) -> io::Result<Vec<u8>> {
        self.store.read(index, archive)
    }

    /// The map XTEA keys by archive.
    pub fn xteas(&self) -> &BTreeMap<u32, XteaKey> {
        &self.xteas
    }

    /// Open the default cache under `caches_root` (the first entry of `caches.json`),
    /// the way the server's `initCacheEnv` does.
    pub fn open_default(caches_root: &Path) -> io::Result<Self> {
        let list: serde_json::Value = read_json(&caches_root.join("caches.json"))?;
        let name = list[0]["name"]
            .as_str()
            .ok_or_else(|| invalid("caches.json has no default cache"))?;
        Self::open(&caches_root.join(name))
    }

    /// Open one cache folder (`main_file_cache.*` plus an optional `keys.json`).
    pub fn open(dir: &Path) -> io::Result<Self> {
        let data = std::fs::read(dir.join("main_file_cache.dat2"))?;
        let mut indices = vec![None; 256];
        for (id, slot) in indices.iter_mut().enumerate() {
            match std::fs::read(dir.join(format!("main_file_cache.idx{id}"))) {
                Ok(bytes) => *slot = Some(bytes),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
        let store = Store::new(data, indices);
        let table = |index| -> io::Result<ReferenceTable> {
            let raw = store.read(META_INDEX, u32::from(index))?;
            ReferenceTable::decode(&container::decode(raw, None)?)
        };
        let configs = table(CONFIGS_INDEX)?;
        let maps = table(MAPS_INDEX)?;

        let keys_path = dir.join("keys.json");
        let mut xteas = BTreeMap::new();
        if keys_path.exists() {
            let keys: BTreeMap<String, XteaKey> = serde_json::from_value(read_json(&keys_path)?)
                .map_err(|e| invalid(format!("keys.json: {e}")))?;
            for (archive, key) in keys {
                let archive = archive
                    .parse()
                    .map_err(|_| invalid(format!("keys.json: bad archive id {archive}")))?;
                xteas.insert(archive, key);
            }
        }
        Ok(Self {
            store,
            configs,
            maps,
            xteas,
            config_groups: Mutex::default(),
        })
    }

    fn file(
        &self,
        index: u8,
        table: &ReferenceTable,
        archive: u32,
        file: u32,
    ) -> io::Result<Option<Vec<u8>>> {
        let Some(archive_ref) = table.archives.get(&archive) else {
            return Ok(None);
        };
        let Some(slot) = archive_ref.file_ids.iter().position(|&id| id == file) else {
            return Ok(None);
        };
        let raw = self.store.read(index, archive)?;
        let group = container::decode(raw, self.xteas.get(&archive))?;
        let mut files = table::split_group(group, archive_ref.file_ids.len())?;
        Ok(Some(files.swap_remove(slot)))
    }

    /// Every archive of any index, as file id to bytes; archives the store lacks are left
    /// out. For tools and tests: the engine itself reads only configs and maps.
    pub fn index(&self, index: u8) -> io::Result<BTreeMap<u32, BTreeMap<u32, Vec<u8>>>> {
        let raw = self.store.read(META_INDEX, u32::from(index))?;
        let table = ReferenceTable::decode(&container::decode(raw, None)?)?;
        let mut out = BTreeMap::new();
        for (&id, a) in &table.archives {
            let Ok(raw) = self.store.read(index, id) else {
                continue;
            };
            let data = container::decode(raw, self.xteas.get(&id).filter(|_| index == MAPS_INDEX))?;
            let files = table::split_group(data, a.file_ids.len())?;
            out.insert(id, a.file_ids.iter().copied().zip(files).collect());
        }
        Ok(out)
    }

    /// The archive of `index` named `name` (by its djb2 hash), as the client looks one up.
    pub fn archive_named(&self, index: u8, name: &str) -> io::Result<Option<u32>> {
        let raw = self.store.read(META_INDEX, u32::from(index))?;
        let table = ReferenceTable::decode(&container::decode(raw, None)?)?;
        Ok(table.names.get(&table::djb2(name)).copied())
    }

    /// Every entry of a config group at once; [`AssetSource::config`] splits the whole
    /// group per call, which is slow for bulk loads such as all loc types.
    pub fn configs(&self, group: u32) -> io::Result<BTreeMap<u32, Vec<u8>>> {
        let Some(archive_ref) = self.configs.archives.get(&group) else {
            return Ok(BTreeMap::new());
        };
        let raw = self.store.read(CONFIGS_INDEX, group)?;
        let data = container::decode(raw, None)?;
        let files = table::split_group(data, archive_ref.file_ids.len())?;
        Ok(archive_ref.file_ids.iter().copied().zip(files).collect())
    }

    /// Named map indices hold `m{x}_{y}` / `l{x}_{y}` groups; unnamed ones keep both
    /// files in group `(x << 8) | y` (terrain file 0, locs file 1).
    fn map_file(&self, map_x: u32, map_y: u32, locs: bool) -> io::Result<Option<Vec<u8>>> {
        if self.maps.names.is_empty() {
            let archive = (map_x << 8) | map_y;
            return self.file(MAPS_INDEX, &self.maps, archive, u32::from(locs));
        }
        let name = format!("{}{map_x}_{map_y}", if locs { 'l' } else { 'm' });
        match self.maps.names.get(&table::djb2(&name)) {
            Some(&archive) => self.file(MAPS_INDEX, &self.maps, archive, 0),
            None => Ok(None),
        }
    }
}

impl AssetSource for Dat2Cache {
    fn config(&self, group: u32, id: u32) -> io::Result<Option<Vec<u8>>> {
        let Some(archive_ref) = self.configs.archives.get(&group) else {
            return Ok(None);
        };
        let Some(slot) = archive_ref.file_ids.iter().position(|&f| f == id) else {
            return Ok(None);
        };
        let mut groups = self.config_groups.lock().unwrap_or_else(|e| e.into_inner());
        let files = match groups.entry(group) {
            std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::btree_map::Entry::Vacant(e) => {
                let raw = self.store.read(CONFIGS_INDEX, group)?;
                let data = container::decode(raw, None)?;
                e.insert(table::split_group(data, archive_ref.file_ids.len())?)
            }
        };
        Ok(files.get(slot).cloned())
    }

    fn configs(&self, group: u32) -> io::Result<BTreeMap<u32, Vec<u8>>> {
        Dat2Cache::configs(self, group)
    }

    fn map_terrain(&self, map_x: u32, map_y: u32) -> io::Result<Option<Vec<u8>>> {
        self.map_file(map_x, map_y, false)
    }

    fn map_locs(&self, map_x: u32, map_y: u32) -> io::Result<Option<Vec<u8>>> {
        self.map_file(map_x, map_y, true)
    }

    fn map_key(&self, map_x: u32, map_y: u32) -> Option<XteaKey> {
        let archive = if self.maps.names.is_empty() {
            (map_x << 8) | map_y
        } else {
            *self
                .maps
                .names
                .get(&table::djb2(&format!("l{map_x}_{map_y}")))?
        };
        self.xteas.get(&archive).copied()
    }

    fn binary(&self, name: &str) -> io::Result<Option<Vec<u8>>> {
        let Ok(raw) = self.store.read(META_INDEX, u32::from(BINARY_INDEX)) else {
            return Ok(None);
        };
        let table = ReferenceTable::decode(&container::decode(raw, None)?)?;
        let Some(&archive) = table.names.get(&table::djb2(name)) else {
            return Ok(None);
        };
        let file = table.archives[&archive]
            .file_ids
            .first()
            .copied()
            .unwrap_or(0);
        self.file(BINARY_INDEX, &table, archive, file)
    }
}

fn read_json(path: &Path) -> io::Result<serde_json::Value> {
    serde_json::from_slice(&std::fs::read(path)?)
        .map_err(|e| invalid(format!("{}: {e}", path.display())))
}

pub(crate) fn invalid(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg.into())
}
