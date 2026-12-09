//! A content pack on disk and in the journal: the bundle (`pack.js`), its manifest beside it
//! (`pack.manifest.json`) and its content data (`pack-data.json`, checked against the
//! manifest's `dataHash`), and the [`Pack`] a world loads from them.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;

use kit_content::Manifest;
use kit_sim::{NpcSpawn, SimRules};

use crate::store::StoredPack;
use serde_json::Value;

/// A pack a world runs.
pub struct Pack {
    /// `<contentHash>:<dataHash>`, the id the journal's epochs name it by ([`Pack::id_of`]).
    pub id: String,
    pub bundle: String,
    pub manifest: Manifest,
    /// The data files content reads with `data.packFile`.
    pub files: BTreeMap<String, String>,
    /// The asset definitions content reads configs from, opened once at boot.
    pub defs: Option<Arc<kit_cache::Definitions>>,
}

impl Pack {
    /// The id of a bundle's manifest and its content data text.
    pub fn id_of(manifest: &Manifest, data: &str) -> String {
        format!(
            "{}:{}",
            manifest.content_hash,
            kit_content::content_hash(data)
        )
    }
}

/// What a world is built from in a pack's content data (or a sim fixture's).
pub struct Content {
    pub rules: SimRules,
    pub npcs: Vec<NpcSpawn>,
    /// The data files content reads with `data.packFile`.
    pub files: BTreeMap<String, String>,
}

impl Content {
    pub fn of(json: &Value) -> Result<Self, String> {
        let (rules, npcs) = kit_sim::replay::content_of(json)?;
        let files = kit_sim::replay::files_of(json)?;
        Ok(Self { rules, npcs, files })
    }
}

/// A pack's files as written by build-pack, or as the journal stores them.
pub struct PackFiles {
    pub bundle: String,
    /// The manifest as written; the journal stores this text.
    pub manifest_text: String,
    pub manifest: Manifest,
    /// The content data (`pack-data.json`).
    pub data: String,
}

impl PackFiles {
    /// The bundle at `bundle` with its manifest beside it, and its content data at `data`.
    pub fn read(bundle: &Path, data: &Path) -> Result<Self, String> {
        let read =
            |p: &Path| std::fs::read_to_string(p).map_err(|e| format!("{}: {e}", p.display()));
        let manifest_path = bundle.with_extension("manifest.json");
        let manifest_text = read(&manifest_path)?;
        let manifest = Manifest::parse(&manifest_text)
            .map_err(|e| format!("{}: {e}", manifest_path.display()))?;
        let data_text = read(data)?;
        let actual = kit_content::content_hash(&data_text);
        if manifest.data_hash.as_deref() != Some(actual.as_str()) {
            return Err(format!(
                "{}: hash {actual} does not match the manifest's dataHash {:?} \
                 (rebuild with yarn workspace @runic/kit build-pack)",
                data.display(),
                manifest.data_hash
            ));
        }
        Ok(Self {
            bundle: read(bundle)?,
            manifest_text,
            manifest,
            data: data_text,
        })
    }

    /// The bundle at `bundle` with `pack-data.json` beside it.
    pub fn beside(bundle: &Path) -> Result<Self, String> {
        Self::read(bundle, &bundle.with_file_name("pack-data.json"))
    }

    /// A journaled pack. The id is what the journal and the chain name, so the contents must
    /// be what it says.
    pub fn from_stored(p: &StoredPack) -> Result<Self, String> {
        let mut data = String::new();
        flate2::read::ZlibDecoder::new(&p.data[..])
            .read_to_string(&mut data)
            .map_err(|e| format!("pack {}: {e}", p.id))?;
        let manifest = Manifest::parse(&p.manifest).map_err(|e| format!("pack {}: {e}", p.id))?;
        let files = Self {
            bundle: p.bundle.clone(),
            manifest_text: p.manifest.clone(),
            manifest,
            data,
        };
        if files.id() != p.id {
            return Err(format!("pack {}: its contents do not match its id", p.id));
        }
        Ok(files)
    }

    pub fn id(&self) -> String {
        Pack::id_of(&self.manifest, &self.data)
    }

    /// As the journal keeps it: bundle and manifest text, zlib content data.
    pub fn stored(&self) -> Result<StoredPack, String> {
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(self.data.as_bytes())
            .map_err(|e| e.to_string())?;
        Ok(StoredPack {
            id: self.id(),
            bundle: self.bundle.clone(),
            manifest: self.manifest_text.clone(),
            data: z.finish().map_err(|e| e.to_string())?,
        })
    }

    /// The pack's content data and the [`Pack`] that runs it, reading configs from `defs`.
    pub fn load(
        &self,
        defs: Option<Arc<kit_cache::Definitions>>,
    ) -> Result<(Content, Pack), String> {
        let json: Value =
            serde_json::from_str(&self.data).map_err(|e| format!("pack data: {e}"))?;
        let content = Content::of(&json)?;
        let pack = Pack {
            id: self.id(),
            bundle: self.bundle.clone(),
            manifest: self.manifest.clone(),
            files: content.files.clone(),
            defs,
        };
        Ok((content, pack))
    }
}
