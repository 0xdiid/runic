//! Gamemode spawn datasets are authoritative shared geometry. Entry packets carry
//! other client datasets; location replay owns these spawns after boot.
use crate::dispatch::WorldHost;
use kit_content::Host;
use kit_protocol::wire::WorldLocSpawn;
use serde::Deserialize;
use serde_json::{Value as Json, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StaticSpawn {
    source_key: Option<String>,
    #[serde(flatten)]
    placement: WorldLocSpawn,
}

impl WorldHost<'_, '_> {
    pub(crate) fn load_static_locations(&mut self) -> Result<(), String> {
        let Some(file) = self.data.files.get("client-data.json") else {
            return Ok(());
        };
        let data: Json =
            serde_json::from_str(file).map_err(|e| format!("client-data.json: {e}"))?;
        let Some(rows) = data
            .get(&self.world.content.gamemode)
            .and_then(|v| v.get("locSpawns"))
        else {
            return Ok(());
        };
        let spawns: Vec<StaticSpawn> = serde_json::from_value(rows.clone())
            .map_err(|e| format!("client-data.json locSpawns: {e}"))?;
        let mut changes = Vec::new();
        for spawn in spawns {
            let p = spawn.placement;
            if p.loc_id <= 0 {
                return Err("static locSpawns require a positive locId".into());
            }
            // Unnamed rows retain identity independent of dataset order. Identical
            // rows collide and must be given distinct explicit source keys.
            let key = spawn.source_key.unwrap_or_else(|| {
                format!(
                    "gamemode.loc:{}",
                    json!([p.x, p.y, p.level, p.loc_id, p.shape, p.rotation])
                )
            });
            changes.push(json!({
                "sourceKey":key,"oldId":0,"newId":p.loc_id,"level":p.level,
                "oldTile":{"x":p.x,"y":p.y},"newTile":{"x":p.x,"y":p.y},
                "newShape":p.shape,"newRotation":p.rotation,
            }));
        }
        if !changes.is_empty() {
            self.call(
                "locs.commitChanges",
                &[json!({"worldViewId":-1,"changes":changes})],
            )?;
        }
        Ok(())
    }
}
