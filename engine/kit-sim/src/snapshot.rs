//! World snapshots: everything a tick can read that the pack and the cache do not fix, as
//! compressed JSON. A snapshot restores onto a freshly built world (same rules, collision and
//! pack), which keeps the static parts. The content sandbox is not in it: a restore starts a
//! new content epoch (docs/DETERMINISM.md section 9).

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};

use kit_combat::{Fighter, HitQueue, Status};
use kit_core::EntityRef;
use kit_ground::{Ground, Views};
use kit_world::{NpcWorld, OverlayStore};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::host::ContentState;
use crate::world::{Npc, Player, World};

#[derive(Deserialize)]
struct Snap {
    tick: u64,
    next_player_id: u32,
    free_player_ids: Vec<u32>,
    next_pid_shuffle: u64,
    players: BTreeMap<u32, Player>,
    #[serde(default)]
    authored_npcs: Option<BTreeMap<u32, crate::NpcSpawn>>,
    npcs: BTreeMap<u32, Npc>,
    npc_world: NpcWorld,
    npc_regions: BTreeMap<i32, BTreeSet<u32>>,
    fighters: BTreeMap<u32, Fighter>,
    npc_fighters: BTreeMap<u32, Fighter>,
    queue: HitQueue,
    interactions: Vec<(EntityRef, Status)>,
    #[serde(with = "kit_core::pairs")]
    combat_routes: BTreeMap<EntityRef, crate::combat::RouteState>,
    ground: Ground,
    ground_views: Views,
    npc_deaths: crate::npcs::NpcDeaths,
    player_deaths: Vec<(u32, crate::death::PlayerDeath)>,
    content: ContentState,
    trades: crate::trade::Trades,
    public_chat: Vec<kit_protocol::players::PublicChat>,
    friends: crate::social::FriendsChats,
    doors: OverlayStore,
    temporary: OverlayStore,
    #[serde(default, with = "kit_core::pairs")]
    scoped_collision: BTreeMap<(i64, i64), OverlayStore>,
    #[serde(default)]
    instance_collision: BTreeMap<i64, kit_world::ViewCollision>,
    /// The saves the world reads at world entry, as of this tick.
    saves: BTreeMap<String, Value>,
    /// The sandbox's handle counters, continued by the next epoch so stale handles never alias.
    counters: [u64; 3],
}

/// [`Snap`] by reference, so taking a snapshot copies nothing.
#[derive(Serialize)]
struct SnapRef<'a> {
    tick: u64,
    next_player_id: u32,
    free_player_ids: &'a Vec<u32>,
    next_pid_shuffle: u64,
    players: &'a BTreeMap<u32, Player>,
    authored_npcs: &'a BTreeMap<u32, crate::NpcSpawn>,
    npcs: &'a BTreeMap<u32, Npc>,
    npc_world: &'a NpcWorld,
    npc_regions: &'a BTreeMap<i32, BTreeSet<u32>>,
    fighters: &'a BTreeMap<u32, Fighter>,
    npc_fighters: &'a BTreeMap<u32, Fighter>,
    queue: &'a HitQueue,
    interactions: &'a Vec<(EntityRef, Status)>,
    combat_routes: Vec<(&'a EntityRef, &'a crate::combat::RouteState)>,
    ground: &'a Ground,
    ground_views: &'a Views,
    npc_deaths: &'a crate::npcs::NpcDeaths,
    player_deaths: &'a Vec<(u32, crate::death::PlayerDeath)>,
    content: &'a ContentState,
    trades: &'a crate::trade::Trades,
    public_chat: &'a Vec<kit_protocol::players::PublicChat>,
    friends: &'a crate::social::FriendsChats,
    doors: &'a OverlayStore,
    temporary: &'a OverlayStore,
    #[serde(with = "kit_core::pairs")]
    scoped_collision: &'a BTreeMap<(i64, i64), OverlayStore>,
    instance_collision: &'a BTreeMap<i64, kit_world::ViewCollision>,
    /// The saves the world reads at world entry, as of this tick.
    saves: &'a BTreeMap<String, Value>,
    /// The sandbox's handle counters, continued by the next epoch so stale handles never alias.
    counters: [u64; 3],
}

impl World {
    /// The world at the end of its last tick, with `saves` (the store's saves) and the content
    /// sandbox's handle counters.
    pub fn snapshot(&self, saves: &BTreeMap<String, Value>, counters: [u64; 3]) -> Vec<u8> {
        let World {
            id: _,
            genesis_ms: _,
            secret: _,
            tick,
            rules: _,
            ruleset: _,
            chat_huffman: _,
            collision,
            paths: _,
            players,
            next_player_id,
            free_player_ids,
            next_pid_shuffle,
            authored_npcs,
            npcs,
            npc_world,
            npc_regions,
            combat,
            combat_routes,
            ground,
            ground_views,
            npc_deaths,
            player_deaths,
            content,
            trades,
            trace: _,
            memo: _,
            public_chat,
            friends,
            tick_ms: _,
        } = self;
        let snap = SnapRef {
            tick: *tick,
            next_player_id: *next_player_id,
            free_player_ids,
            next_pid_shuffle: *next_pid_shuffle,
            players,
            authored_npcs,
            npcs,
            npc_world,
            npc_regions,
            fighters: &combat.players,
            npc_fighters: &combat.npcs,
            queue: &combat.queue,
            interactions: &combat.interactions,
            combat_routes: combat_routes.iter().collect(),
            ground,
            ground_views,
            npc_deaths,
            player_deaths,
            content,
            trades,
            public_chat,
            friends,
            doors: &collision.doors,
            temporary: &collision.temporary,
            scoped_collision: &collision.scoped,
            instance_collision: &collision.instances,
            saves,
            counters,
        };
        let json = serde_json::to_vec(&snap).expect("snapshot serializes");
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        z.write_all(&json).expect("in memory");
        z.finish().expect("in memory")
    }

    /// Overwrites this freshly built world with a snapshot. Returns the snapshot's saves and
    /// sandbox counters.
    pub fn restore(&mut self, bytes: &[u8]) -> Result<(BTreeMap<String, Value>, [u64; 3]), String> {
        let mut json = Vec::new();
        flate2::read::ZlibDecoder::new(bytes)
            .read_to_end(&mut json)
            .map_err(|e| format!("snapshot: {e}"))?;
        let s: Snap = serde_json::from_slice(&json).map_err(|e| format!("snapshot: {e}"))?;
        // A snapshot without an authored baseline cannot classify unknown IDs safely.
        let previous = s.authored_npcs.unwrap_or_else(|| {
            s.npcs
                .iter()
                .filter(|(id, _)| {
                    self.authored_npcs.contains_key(id) && !s.content.npcs.contains_key(id)
                })
                .map(|(id, npc)| (*id, npc.spawn.clone()))
                .collect()
        });
        for id in self.authored_npcs.keys() {
            if !previous.contains_key(id) && s.npcs.contains_key(id) {
                return Err(format!(
                    "authored NPC {id} collides with an existing runtime NPC"
                ));
            }
        }
        self.tick = s.tick;
        self.next_player_id = s.next_player_id;
        self.free_player_ids = s.free_player_ids;
        self.next_pid_shuffle = s.next_pid_shuffle;
        self.players = s.players;
        self.npcs = s.npcs;
        self.npc_world = s.npc_world;
        self.npc_regions = s.npc_regions;
        {
            self.combat.players = s.fighters;
            self.combat.npcs = s.npc_fighters;
            self.combat.queue = s.queue;
            self.combat.interactions = s.interactions;
            self.combat_routes = s.combat_routes;
        }
        self.ground.restore(s.ground);
        self.ground_views = s.ground_views;
        self.npc_deaths = s.npc_deaths;
        self.player_deaths = s.player_deaths;
        self.content = s.content;
        self.sync_rules();
        self.trades = s.trades;
        self.public_chat = s.public_chat;
        self.friends = s.friends;
        self.collision.doors = s.doors;
        self.collision.temporary = s.temporary;
        self.collision.scoped = s.scoped_collision;
        self.collision.instances = s.instance_collision;
        // Old checkpoints have no built instance collision. Block these views
        // until tick preparation rebuilds them with cache data, never borrow overworld.
        for instance in self.content.instances.values() {
            self.collision
                .instances
                .entry(instance.world_view)
                .or_default();
        }
        for group in self.content.shared_instances.values() {
            self.collision
                .instances
                .entry(group.world_view)
                .or_default();
        }
        self.collision.owner = None;
        self.collision.scope_view = None;
        self.collision.view = None;
        let removed: Vec<_> = previous
            .keys()
            .filter(|id| !self.authored_npcs.contains_key(id))
            .copied()
            .collect();
        let changed: Vec<_> = self
            .authored_npcs
            .iter()
            .filter(|(id, spawn)| previous.get(id) != Some(*spawn))
            .map(|(_, spawn)| spawn.clone())
            .collect();
        for id in removed {
            self.remove_npc(id);
        }
        for spawn in changed {
            self.remove_npc(spawn.id);
            let generation = match self.content.retired_npc_generations.get(&spawn.id) {
                Some(g) if (0..kit_core::MAX_SAFE_INTEGER).contains(g) => g + 1,
                Some(_) => {
                    return Err(format!("NPC {} interaction generation exhausted", spawn.id));
                }
                None => 0,
            };
            self.content.npcs.entry(spawn.id).or_default().generation = generation;
            self.insert_authored_npc(spawn);
        }
        // Dynamic spawns can introduce default type entries absent from the
        // freshly loaded authored rules. Restore the same spawn-time invariants
        // before combat or spatial queries read the retained runtime NPCs.
        for npc in self.npcs.values() {
            self.rules.npc_types.entry(npc.spawn.type_id).or_default();
            self.rules.max_npc_size = self.rules.max_npc_size.max(npc.spawn.size);
        }
        crate::entities::install_all(self);
        Ok((s.saves, s.counters))
    }
}

/// Deserializes `&'static str` send contexts; the handful of names leak once per restore.
pub(crate) fn static_strs<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<(&'static str, kit_protocol::wire::ServerMessage)>, D::Error> {
    let v = Vec::<(String, kit_protocol::wire::ServerMessage)>::deserialize(d)?;
    Ok(v.into_iter().map(|(k, m)| (&*k.leak(), m)).collect())
}

/// Just the saves of a snapshot (a rollback's source).
pub fn snapshot_saves(bytes: &[u8]) -> Result<BTreeMap<String, Value>, String> {
    #[derive(Deserialize)]
    struct Saves {
        saves: BTreeMap<String, Value>,
    }
    let mut json = Vec::new();
    flate2::read::ZlibDecoder::new(bytes)
        .read_to_end(&mut json)
        .map_err(|e| format!("snapshot: {e}"))?;
    let s: Saves = serde_json::from_slice(&json).map_err(|e| format!("snapshot: {e}"))?;
    Ok(s.saves)
}

#[cfg(test)]
mod authored_spawn_tests {
    use super::*;
    use crate::{NpcSpawn, SimRules, default_rules};

    fn spawn(id: u32, x: i32) -> NpcSpawn {
        NpcSpawn {
            id,
            type_id: 560,
            x,
            y: 100,
            size: 1,
            hp: 10,
            hp_max: 10,
            ..Default::default()
        }
    }
    fn world(spawns: Vec<NpcSpawn>) -> World {
        World::new(
            "migration".into(),
            0,
            [0; 32],
            0,
            SimRules::default(),
            Default::default(),
            spawns,
            default_rules(),
        )
    }
    #[test]
    fn preserves_unchanged_live_state_and_migrates_only_authored_changes() {
        let mut old = world(vec![spawn(1, 100), spawn(2, 110), spawn(3, 120)]);
        old.content.npcs.entry(2).or_default().generation = 17;
        old.npcs.get_mut(&1).unwrap().next_aggression_check = 987;
        old.npc_world.npcs.get_mut(&1).unwrap().actor.rot = 123;
        old.insert_authored_npc(spawn(90, 190)); // runtime NPC, absent from baseline
        let saves = BTreeMap::from([("player".into(), serde_json::json!({"quest":"done"}))]);
        let bytes = old.snapshot(&saves, [1, 2, 3]);
        let mut next = world(vec![spawn(1, 100), spawn(2, 210), spawn(4, 140)]);
        let (restored, counters) = next.restore(&bytes).unwrap();
        assert_eq!(restored, saves);
        assert_eq!(counters, [1, 2, 3]);
        assert_eq!(next.npcs[&1].next_aggression_check, 987);
        assert_eq!(next.npc_world.npcs[&1].actor.rot, 123);
        assert_eq!(next.npc_world.npcs[&2].actor.tile_x, 210);
        assert_eq!(next.content.npcs[&2].generation, 18);
        assert!(!next.npcs.contains_key(&3));
        assert!(!next.npc_world.npcs.contains_key(&3));
        assert!(next.npc_regions.values().all(|ids| !ids.contains(&3)));
        assert_eq!(next.npc_world.npcs[&4].actor.tile_x, 140);
        assert_eq!(next.npc_world.npcs[&90].actor.tile_x, 190);
        // The new baseline is saved: restarting again must not reset the live NPC.
        next.npcs.get_mut(&2).unwrap().next_aggression_check = 456;
        let mut again = world(vec![spawn(1, 100), spawn(2, 210), spawn(4, 140)]);
        again.restore(&next.snapshot(&restored, counters)).unwrap();
        assert_eq!(again.npcs[&2].next_aggression_check, 456);
        assert_eq!(again.content.npcs[&2].generation, 18);
    }
    #[test]
    fn restores_dynamic_type_and_size_invariants_into_fresh_rules() {
        let mut old = world(vec![]);
        let mut runtime = spawn(90, 190);
        runtime.type_id = 900_001;
        runtime.size = 4;
        old.rules.npc_types.entry(runtime.type_id).or_default();
        old.insert_authored_npc(runtime);
        let mut next = world(vec![]);
        assert!(!next.rules.npc_types.contains_key(&900_001));
        next.restore(&old.snapshot(&BTreeMap::new(), [0; 3]))
            .unwrap();
        assert!(next.rules.npc_types.contains_key(&900_001));
        assert_eq!(next.rules.max_npc_size, 4);
        assert_eq!(next.npcs[&90].spawn.type_id, 900_001);
        assert!(next.combat.npcs.contains_key(&90));
    }
    #[test]
    fn refuses_to_replace_runtime_npc_with_new_authored_id() {
        let mut old = world(vec![]);
        old.insert_authored_npc(spawn(4, 100));
        let bytes = old.snapshot(&BTreeMap::new(), [0; 3]);
        let mut next = world(vec![spawn(4, 200)]);
        assert!(next.restore(&bytes).unwrap_err().contains("collides"));
        assert_eq!(next.npc_world.npcs[&4].actor.tile_x, 200);
    }
    #[test]
    fn legacy_snapshot_updates_known_ids_and_retains_unclassified_npcs() {
        let old = world(vec![spawn(1, 100), spawn(90, 190)]);
        let bytes = old.snapshot(&BTreeMap::new(), [0; 3]);
        let mut data = Vec::new();
        flate2::read::ZlibDecoder::new(bytes.as_slice())
            .read_to_end(&mut data)
            .unwrap();
        let mut json: Value = serde_json::from_slice(&data).unwrap();
        json.as_object_mut().unwrap().remove("authored_npcs");
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder
            .write_all(&serde_json::to_vec(&json).unwrap())
            .unwrap();
        let mut next = world(vec![spawn(1, 200), spawn(2, 220)]);
        next.restore(&encoder.finish().unwrap()).unwrap();
        assert_eq!(next.npc_world.npcs[&1].actor.tile_x, 200);
        assert_eq!(next.npc_world.npcs[&2].actor.tile_x, 220);
        assert_eq!(next.npc_world.npcs[&90].actor.tile_x, 190);
    }
}
