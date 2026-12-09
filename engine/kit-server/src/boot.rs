//! What a world starts from: the boot checkpoint (the world row, the saves as they were at
//! boot, content data, collision and the pack). The live world and the validator each build
//! their own [`Runner`] from the same [`Genesis`], on their own thread.

use std::collections::BTreeMap;
use std::sync::Arc;

use kit_core::{JournalEntry, TickContext};
use kit_protocol::wire::ServerMessage;
use kit_sim::root::{Roots, Trace};
use kit_sim::{
    Content, Data, KitContent, MemStore, NoContent, NpcSpawn, Outbox, SharedRuleset, SimRules,
    World, WorldState,
};
use kit_world::CollisionWorld;
use serde_json::Value;

use crate::pack::{Pack, PackFiles};
use crate::registry::Registry;
use crate::store::StoredPack;

pub struct Genesis {
    /// `tick` is the boot tick: the world is fresh there, and the journal after it replays.
    pub state: WorldState,
    pub gamemode: String,
    /// The rules the gamemode plays by.
    pub ruleset: SharedRuleset,
    pub rules: SimRules,
    pub npcs: Vec<NpcSpawn>,
    pub collision: CollisionWorld,
    pub pack: Option<Pack>,
    /// The fixture's data files when there is no pack (a pack carries its own).
    pub content_files: BTreeMap<String, String>,
    /// The server binary's rulesets and minigames: an upgraded pack plays its own ruleset.
    pub registry: Arc<Registry>,
    /// Every save at boot. ponytail: all in memory; a save history table if accounts outgrow it.
    pub saves: BTreeMap<String, Value>,
    /// The account directory at boot: login name -> save key.
    pub names: BTreeMap<String, String>,
}

/// One deterministic instance: a world, its content and its own saves.
pub struct Runner {
    pub world: World,
    pub content: Box<dyn Content>,
    /// The boot saves plus this runner's own writes; the world reads saves only from here.
    pub saves: MemStore,
}

impl Genesis {
    /// This world on a journaled pack (`None`: no pack), with the content data and the ruleset
    /// it carries. The boot pack keeps the boot's ruleset, which `--ruleset` may have chosen.
    pub fn with_pack(&self, stored: Option<&StoredPack>) -> Result<Genesis, String> {
        let mut g = Genesis {
            state: self.state.clone(),
            gamemode: self.gamemode.clone(),
            ruleset: self.ruleset.clone(),
            rules: self.rules.clone(),
            npcs: self.npcs.clone(),
            collision: self.collision.clone(),
            pack: None,
            content_files: self.content_files.clone(),
            registry: self.registry.clone(),
            saves: self.saves.clone(),
            names: self.names.clone(),
        };
        let Some(stored) = stored else {
            return Ok(g);
        };
        let files = PackFiles::from_stored(stored)?;
        let defs = self.pack.as_ref().and_then(|b| b.defs.clone());
        let (content, pack) = files.load(defs)?;
        if pack.id != self.pack_id() {
            g.ruleset = self.registry.named(&pack.manifest.ruleset)?;
        }
        g.rules = content.rules;
        g.rules.world_number = self.rules.world_number;
        g.npcs = content.npcs;
        g.pack = Some(pack);
        Ok(g)
    }

    /// What every client is sent on entry: the pack's client files and the appearance schema.
    /// A malformed pack file fails the boot or upgrade.
    pub fn client_sends(&self) -> Result<Vec<ServerMessage>, String> {
        let pack = self.pack.as_ref();
        let mut sends = kit_sim::client_sends(
            pack.map(|p| &p.files),
            pack.and_then(|p| p.defs.as_deref()),
            &self.gamemode,
        )
        .map_err(|e| format!("content pack: {e}"))?;
        if let Some(schema) = &self.rules.appearance_schema {
            sends.push(ServerMessage::AppearanceSchema(schema.clone()));
        }
        Ok(sends)
    }

    /// The pack id epochs record (`none` without a pack).
    pub fn pack_id(&self) -> String {
        self.pack
            .as_ref()
            .map_or_else(|| "none".into(), |p| p.id.clone())
    }

    /// The player slots this world's rules allow (`playerSync.maxPlayers`).
    pub fn player_slots(&self) -> usize {
        self.rules.player_sync.unwrap_or_default().player_slots()
    }

    pub fn build(&self) -> Result<Runner, String> {
        let s = &self.state;
        let mut world = World::new(
            s.world.clone(),
            s.genesis_ms,
            s.secret,
            s.tick,
            self.rules.clone(),
            self.collision.clone(),
            self.npcs.clone(),
            self.ruleset.clone(),
        );
        world.tick_ms = s.tick_ms;
        world.content.gamemode = self.gamemode.clone();
        world.load_groups(&self.saves);
        let content: Box<dyn Content> = match &self.pack {
            None => {
                (world.load_ruleset(&self.content_files))
                    .map_err(|e| format!("content data: {e}"))?;
                Box::new(NoContent)
            }
            Some(p) => {
                let data = Data {
                    defs: p.defs.clone(),
                    files: p.files.clone(),
                    minigames: self.registry.minigames.clone(),
                    ..Data::default()
                };
                // Registration runs outside any tick: the boot tick's time, no inputs.
                let root = kit_core::inputs_root(&[]);
                let mut ctx = TickContext::timed(s.genesis_ms, s.tick_ms, s.tick, &s.secret, &root);
                Box::new(
                    KitContent::load(&p.bundle, &p.manifest, data, &mut world, &mut ctx)
                        .map_err(|e| format!("content pack: {e}"))?,
                )
            }
        };
        let saves = MemStore {
            players: self.saves.clone(),
            names: self.names.clone(),
            ..MemStore::default()
        };
        world.content.pack = Some(self.pack_id());
        Ok(Runner {
            world,
            content,
            saves,
        })
    }
}

impl Genesis {
    /// A new content epoch from a snapshot ([`Runner::snapshot`]): a freshly loaded sandbox
    /// over the snapshot's world and saves. On the same pack, handles from the load mean the
    /// same and later ones are dropped or dead; on another pack the new load's replace them all.
    /// Every player in the world is reattached (content sees a login).
    pub fn resume(&self, snapshot: &[u8]) -> Result<Runner, String> {
        let mut run = self.build()?;
        let [binding, f, _] = run.content.counters();
        let loaded = run.world.content.take_loaded();
        let (saves, mut counters) = run.world.restore(snapshot)?;
        let here = self.pack_id();
        match run.world.content.pack.as_deref() {
            Some(pack) if pack != here => {
                run.world.content.adopt(loaded);
                // The sweep must not reach this load's handles if it made more than the old world.
                counters[1] = counters[1].max(f);
            }
            _ => run.world.content.rebase(binding, f),
        }
        run.world.content.pack = Some(here);
        run.content.continue_counters(counters);
        run.saves = MemStore {
            players: saves,
            // Snapshots hold no directory: the boot directory carries it.
            names: self.names.clone(),
            ..MemStore::default()
        };
        let w = &run.world;
        let root = kit_core::inputs_root(&[]);
        let mut ctx = TickContext::timed(w.genesis_ms, w.tick_ms, w.tick, &w.secret, &root);
        let ids: Vec<u32> = w.players.keys().copied().collect();
        run.content.on_world_reattach(&mut run.world, &mut ctx);
        for id in ids {
            run.content.on_reattach(&mut run.world, &mut ctx, id);
        }
        run.world.content.logs.clear();
        Ok(run)
    }
}

impl Runner {
    /// Drops the operator console's loc edits: a boot loads a cache rebuilt since they were made,
    /// so what they showed is either in it or waits for the next publish. Live and validator both
    /// run this on the boot snapshot, so their roots agree.
    pub fn clear_operator_locs(&mut self) -> usize {
        let tick = self.world.tick;
        self.content.clear_operator_locs(&mut self.world, tick)
    }

    /// The world at the end of its last tick, with its saves.
    pub fn snapshot(&mut self) -> Vec<u8> {
        let counters = self.content.counters();
        self.world.snapshot(&self.saves.players, counters)
    }

    /// Runs a journaled tick; with `trace`, also returns its area roots phase by phase.
    pub fn step(&mut self, entry: &JournalEntry, trace: bool) -> Result<(Outbox, Trace), String> {
        self.world.trace = trace.then(Vec::new);
        let out = self
            .world
            .tick(entry, &mut self.saves, self.content.as_mut())
            .map_err(|e| format!("tick {}: {e}", entry.tick))?;
        Ok((out, self.world.trace.take().unwrap_or_default()))
    }

    /// Runs a journaled tick traced; also returns the state root it ended with.
    pub fn step_root(&mut self, entry: &JournalEntry) -> Result<(Outbox, Trace, [u8; 32]), String> {
        let (out, trace) = self.step(entry, true)?;
        let root = kit_sim::root::combine(&trace.last().expect("traced").1);
        Ok((out, trace, root))
    }

    pub fn roots(&mut self) -> Roots {
        self.world.roots(self.content.as_mut())
    }
}
