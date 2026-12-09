//! The state root: SHA-256 per area over the `Debug` dump of everything that steers later
//! ticks, then SHA-256 over the area roots. Roots compare runs of the same engine build (the
//! live world and its validator), so `Debug` is canonical enough: every map is a `BTreeMap`.
//!
//! Not covered: content data, combat rules and static overworld collision (fixed by the pack hash and the cache),
//! pathfinder scratch, the per-recipient sync sessions (they only shape outbound bytes, and use
//! `HashMap`s), content logs, and module-level state inside the sandbox (content keeps what
//! matters in `player.state` and the other host-visible stores; the sandbox's registry and
//! handle tables are covered through `Content::digest`).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::{self, Write};

use kit_combat::{CombatWorld, Fighter};
use kit_core::CanonicalEncode;
use sha2::{Digest, Sha256};

use crate::content::Content;
use crate::host::ContentState;
use crate::world::{Npc, Player, World};

pub const AREAS: [&str; 10] = [
    "world",
    "players",
    "npcs",
    "combat",
    "ground",
    "collision",
    "deaths",
    "content players",
    "content",
    "sandbox",
];

pub type Roots = [[u8; 32]; AREAS.len()];
/// Area roots at the start of a tick (`"start"`) and after each phase, in order.
pub type Trace = Vec<(&'static str, Roots)>;

/// Buffers the dump so SHA-256 sees large blocks, not every tiny `Debug` piece.
struct Sink(Sha256, Vec<u8>);

impl Sink {
    fn bytes(&mut self, b: &[u8]) {
        self.1.extend_from_slice(b);
        if self.1.len() >= 1 << 16 {
            self.0.update(&self.1);
            self.1.clear();
        }
    }
}

impl Write for Sink {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        self.bytes(s.as_bytes());
        Ok(())
    }
}

fn root(f: impl FnOnce(&mut Sink) -> fmt::Result) -> [u8; 32] {
    let mut s = Sink(Sha256::new(), Vec::with_capacity(1 << 17));
    f(&mut s).expect("hashing never fails");
    s.0.update(&s.1);
    s.0.finalize().into()
}

type Table<K, V> = BTreeMap<K, (V, [u8; 32])>;

/// The last value and hash of each entry of the large NPC maps: an unchanged entry (by `==`)
/// reuses its hash, so a root costs a comparison per idle NPC instead of a `Debug` dump.
#[derive(Default)]
pub(crate) struct Memo {
    npcs: Table<u32, Npc>,
    actors: Table<u32, kit_world::Npc>,
    fighters: Table<u32, Fighter>,
    occupancy: Table<(i32, i32, i32), BTreeSet<u32>>,
    regions: Table<i32, BTreeSet<u32>>,
    stacks: Table<u32, kit_ground::Stack>,
    instance_collision: Table<i64, kit_world::ViewCollision>,
}

fn table<K, V>(s: &mut Sink, memo: &mut Table<K, V>, map: &BTreeMap<K, V>)
where
    K: Ord + Clone + CanonicalEncode,
    V: Clone + PartialEq + fmt::Debug,
{
    let entry = |k: &K, v: &V| {
        root(|s| {
            let mut key = Vec::new();
            k.encode(&mut key);
            s.bytes(&key);
            write!(s, "{v:?}")
        })
    };
    // The table's digest is the wrapping sum of its entry hashes (each binds its key), so an
    // unchanged entry costs a comparison and four additions.
    let mut sum = [0u64; 4];
    let mut new = Vec::new();
    // Both maps are sorted: walk them together.
    let mut cached = memo.iter_mut().peekable();
    for (k, v) in map {
        while cached.next_if(|(c, _)| *c < k).is_some() {}
        let h = match cached.next_if(|(c, _)| *c == k) {
            Some((_, (old, h))) if old == v => *h,
            Some((_, slot)) => {
                *slot = (v.clone(), entry(k, v));
                slot.1
            }
            None => {
                let h = entry(k, v);
                new.push((k.clone(), (v.clone(), h)));
                h
            }
        };
        for (i, part) in h.as_chunks::<8>().0.iter().enumerate() {
            sum[i] = sum[i].wrapping_add(u64::from_be_bytes(*part));
        }
    }
    s.bytes(&(map.len() as u64).to_be_bytes());
    sum.iter().for_each(|p| s.bytes(&p.to_be_bytes()));
    memo.extend(new);
    if memo.len() > map.len() {
        memo.retain(|k, _| map.contains_key(k));
    }
}

/// Combines area roots into the state root.
pub fn combine(roots: &Roots) -> [u8; 32] {
    let mut h = Sha256::new();
    roots.iter().for_each(|r| h.update(r));
    h.finalize().into()
}

/// The first point two traces of the same tick differ at: the phase and its differing areas.
/// `"start"` means the states differed before the tick ran.
pub fn divergence(a: &Trace, b: &Trace) -> Option<(&'static str, Vec<&'static str>)> {
    a.iter()
        .zip(b)
        .find(|(x, y)| x.0 != y.0 || x.1 != y.1)
        .map(|(x, y)| (x.0, diff(&x.1, &y.1)))
        .or_else(|| (a.len() != b.len()).then_some(("phases", Vec::new())))
}

/// The areas whose roots differ.
pub fn diff(a: &Roots, b: &Roots) -> Vec<&'static str> {
    (0..AREAS.len())
        .filter(|&i| a[i] != b[i])
        .map(|i| AREAS[i])
        .collect()
}

fn player(s: &mut Sink, p: &Player) -> fmt::Result {
    // Exhaustive, so a new field has to be placed here or named as uncovered.
    let Player {
        id,
        name,
        account,
        actor,
        record,
        online_time_ms,
        appearance,
        anim,
        pid,
        pending_walk,
        walk_destination,
        walk_repath_after,
        pending_seqs,
        npc_combat,
        interaction,
        interaction_dirty,
        energy_dirty,
        snap,
        appearance_changed,
        appearance_snapshot,
        player_sync: _,
        npc_sync: _,
        combat_rules,
        respawn,
        combat_timer,
        charge_drain_at,
        equipment_charge_drains,
        locked,
        aggression,
        next_hp_regen,
        hitpoint_regen_token,
        hitpoint_regen_sources,
        special_energy,
        next_special_regen,
        orphaned_at,
        last_seq,
        rank,
        guest,
        chat_ticks,
        face_dir,
        pvp,
    } = p;
    // Absent while it is the name key, so older roots stay the same.
    if *account != crate::world::account_key(name) {
        write!(s, "{account:?}")?;
    }
    if *online_time_ms != 0 {
        write!(s, "onlineTimeMs{online_time_ms}")?;
    }
    // Absent while unset, so older roots stay the same.
    if *charge_drain_at != 0 {
        write!(s, "drain{charge_drain_at:?}")?;
    }
    if !equipment_charge_drains.is_empty() {
        write!(s, "equipmentDrains{equipment_charge_drains:?}")?;
    }
    if *guest {
        write!(s, "guest")?;
    }
    write!(
        s,
        "{id:?}{name:?}{actor:?}{record:?}{appearance:?}{anim:?}{:?}{pending_walk:?}\
         {walk_destination:?}{walk_repath_after:?}{pending_seqs:?}{npc_combat:?}{interaction:?}\
         {interaction_dirty:?}{energy_dirty:?}{snap:?}{appearance_changed:?}\
         {appearance_snapshot:?}{combat_rules:?}{respawn:?}{combat_timer:?}{locked:?}",
        pid.to_bits()
    )?;
    write!(s, "{aggression:?}")?;
    if let Some(token) = hitpoint_regen_token {
        write!(s, "hpRegenToken:{token:?}")?;
    }
    if !hitpoint_regen_sources.is_empty() {
        write!(s, "hpRegenSources:{hitpoint_regen_sources:?}")?;
    }
    write!(
        s,
        "{next_hp_regen:?}{special_energy:?}{next_special_regen:?}{orphaned_at:?}{last_seq:?}\
         {rank:?}{chat_ticks:?}{face_dir:?}{pvp:?};"
    )
}

fn content(s: &mut Sink, c: &ContentState) -> fmt::Result {
    let ContentState {
        pack: _,
        shared_loc_collision,
        loc_collision_version,
        ids: _,
        players: _,
        subscriptions,
        next_id,
        dialog_serial,
        lock_serial,
        scheduler,
        jobs,
        next_job,
        on_terminate,
        deferred,
        logs: _,
        pending,
        open_hooks,
        close_hooks,
        widget_close,
        hooks,
        trackers,
        gamemode,
        npcs,
        next_npc,
        retired_npc_generations,
        player_session_generations,
        combat_lifetimes,
        actors,
        actions,
        loc_changes,
        loc_revisions,
        named_loc_revisions,
        temp_locs,
        next_temp_loc_token,
        next_named_loc_token,
        temp_loc_store,
        scoped_temp_loc_stores,
        personal_locs,
        loc_anims,
        loc_anim_sources,
        named_loc_anims,
        pending_named_loc_anims,
        pending_legacy_loc_anims,
        next_loc_animation_request,
        raw_mounts,
        // Follows the widget stream; the mounts it leads to are in the players' widgets.
        roots: _,
        zone_revs,
        zone_seen,
        instances,
        instance_collision_mappings,
        shared_instances,
        live_scenes,
        next_world_view,
        world_entities,
        entity_generations,
        entity_source_revisions,
        entity_deck_locs,
        entity_scene_dirty,
        entity_extra_collision,
        entity_template_collision,
        aboard,
        entity_views,
        encoders,
        snapshots,
        // Drained within the call that queued it.
        equipment_ops: _,
        saves,
        walk_steps,
        multi_areas,
        pin_salts,
        logout_saves,
        groups,
        group_saves,
        world_state,
    } = c;
    if !loc_changes.is_empty() {
        write!(s, "shared_loc_collision:{shared_loc_collision:?}")?;
    }
    // Absent at version 0 so older roots stay the same; version 2 also covers
    // personal-only worlds.
    if *loc_collision_version != 0
        && (!loc_changes.is_empty() || (*loc_collision_version >= 2 && !personal_locs.is_empty()))
    {
        write!(s, "loc_collision_version:{loc_collision_version}")?;
    }
    // Absent from roots until a world has groups, so older roots stay the same.
    if !groups.is_empty() || !group_saves.is_empty() {
        write!(s, "{groups:?}{group_saves:?}")?;
    }
    if !world_state.is_empty() {
        write!(s, "{world_state:?}")?;
    }
    if !scoped_temp_loc_stores.is_empty() {
        write!(s, "{scoped_temp_loc_stores:?}")?;
    }
    if !named_loc_revisions.is_empty() {
        write!(s, "named_loc_revisions:{named_loc_revisions:?}")?;
    }
    if !loc_revisions.is_empty() {
        write!(s, "loc_revisions:{loc_revisions:?}")?;
    }
    if *next_loc_animation_request != 0 {
        write!(s, "next_loc_animation_request:{next_loc_animation_request}")?;
    }
    if !pending_legacy_loc_anims.is_empty() {
        write!(s, "pending_legacy_loc_anims:{pending_legacy_loc_anims:?}")?;
    }
    if !pending_named_loc_anims.is_empty() {
        write!(s, "pending_named_loc_anims:{pending_named_loc_anims:?}")?;
    }
    if !named_loc_anims.is_empty() {
        write!(s, "named_loc_anims:{named_loc_anims:?}")?;
    }
    if !instance_collision_mappings.is_empty() {
        write!(
            s,
            "instance_collision_mappings:{instance_collision_mappings:?}"
        )?;
    }
    if !loc_anim_sources.is_empty() {
        write!(s, "loc_anim_sources:{loc_anim_sources:?}")?;
    }
    if !loc_anims.is_empty() {
        write!(s, "{loc_anims:?}")?;
    }
    if !combat_lifetimes.is_empty() {
        write!(s, "combat_lifetimes:{combat_lifetimes:?}")?;
    }
    if !player_session_generations.is_empty() {
        write!(
            s,
            "player_session_generations:{player_session_generations:?}"
        )?;
    }
    if !retired_npc_generations.is_empty() {
        write!(s, "retired_npc_generations:{retired_npc_generations:?}")?;
    }
    if *lock_serial != 0 {
        write!(s, "lock_serial:{lock_serial:?}")?;
    }
    if !raw_mounts.is_empty() {
        write!(s, "{raw_mounts:?}")?;
    }
    if !entity_template_collision.is_empty() {
        write!(s, "entity_template_collision:{entity_template_collision:?}")?;
    }
    if !entity_extra_collision.is_empty() {
        write!(s, "entity_extra_collision:{entity_extra_collision:?}")?;
    }
    if !entity_deck_locs.is_empty() {
        write!(s, "entity_deck_locs:{entity_deck_locs:?}")?;
    }
    if !entity_scene_dirty.is_empty() {
        write!(s, "entity_scene_dirty:{entity_scene_dirty:?}")?;
    }
    if !entity_source_revisions.is_empty() {
        write!(s, "entity_source_revisions:{entity_source_revisions:?}")?;
    }
    if !entity_generations.is_empty() {
        write!(s, "entity_generations:{entity_generations:?}")?;
    }
    if !world_entities.is_empty() || !aboard.is_empty() || !entity_views.is_empty() {
        write!(s, "{world_entities:?}{aboard:?}{entity_views:?}")?;
    }
    if *next_named_loc_token != 0 {
        write!(s, "named-loc-owner:{next_named_loc_token}")?;
    }
    if *next_temp_loc_token != 0 {
        write!(s, "temp-loc-owner:{next_temp_loc_token}")?;
    }
    write!(
        s,
        "{subscriptions:?}{next_id:?}{dialog_serial:?}{scheduler:?}{jobs:?}{next_job:?}\
         {on_terminate:?}{deferred:?}{pending:?}{open_hooks:?}{close_hooks:?}{widget_close:?}\
         {hooks:?}{trackers:?}{gamemode:?}{npcs:?}{next_npc:?}{actors:?}{actions:?}\
         {loc_changes:?}{temp_locs:?}{temp_loc_store:?}{personal_locs:?}{zone_revs:?}{zone_seen:?}\
         {instances:?}{shared_instances:?}{live_scenes:?}{next_world_view:?}{encoders:?}{snapshots:?}{saves:?}\
         {walk_steps:?}{multi_areas:?}{pin_salts:?}{logout_saves:?}"
    )
}

impl World {
    /// The root of each area in [`AREAS`].
    pub fn roots(&self, content_: &mut dyn Content) -> Roots {
        let World {
            id,
            genesis_ms,
            secret,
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
            authored_npcs: _,
            npcs,
            npc_world,
            npc_regions,
            combat,
            combat_routes,
            ground,
            ground_views,
            npc_deaths,
            player_deaths,
            content: c,
            trades,
            trace: _,
            memo,
            public_chat,
            friends,
            tick_ms,
        } = self;
        let memo = &mut *memo.borrow_mut();
        let CombatWorld {
            players: fighters,
            npcs: npc_fighters,
            queue,
            rules: _,
            interactions,
        } = combat;
        [
            root(|s| {
                write!(
                    s,
                    "{id:?}{genesis_ms:?}{secret:?}{tick:?}{next_player_id:?}\
                     {free_player_ids:?}{next_pid_shuffle:?}{public_chat:?}{friends:?}{trades:?}"
                )?;
                // Only a non-default cadence enters the root, so 600 ms roots are unchanged.
                if *tick_ms != kit_core::DEFAULT_TICK_MS {
                    write!(s, "{tick_ms:?}")?;
                }
                Ok(())
            }),
            root(|s| players.values().try_for_each(|p| player(s, p))),
            root(|s| {
                table(s, &mut memo.npcs, npcs);
                table(s, &mut memo.actors, &npc_world.npcs);
                table(s, &mut memo.occupancy, npc_world.occupancy());
                table(s, &mut memo.regions, npc_regions);
                write!(s, "{npc_deaths:?}")
            }),
            root(|s| {
                table(s, &mut memo.fighters, npc_fighters);
                write!(s, "{fighters:?}{queue:?}{interactions:?}{combat_routes:?}")
            }),
            root(|s| {
                table(s, &mut memo.stacks, ground.stack_map());
                write!(s, "{ground:?}{ground_views:?}")
            }),
            root(|s| {
                write!(s, "{:?}{:?}", collision.doors, collision.temporary)?;
                if !collision.instances.is_empty() {
                    table(s, &mut memo.instance_collision, &collision.instances);
                }
                if !collision.scoped.is_empty() {
                    write!(s, "{:?}composed", collision.scoped)?;
                }
                Ok(())
            }),
            root(|s| write!(s, "{player_deaths:?}")),
            root(|s| write!(s, "{:?}", c.players)),
            root(|s| content(s, c)),
            root(|s| s.write_str(&content_.digest())),
        ]
    }

    /// SHA-256 over the area roots.
    pub fn state_root(&self, content: &mut dyn Content) -> [u8; 32] {
        combine(&self.roots(content))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn divergence_names_the_first_phase_and_its_areas() {
        let a: Roots = [[0; 32]; AREAS.len()];
        let mut b = a;
        b[1] = [1; 32];
        let x = vec![("start", a), ("movement", a), ("combat", a)];
        assert_eq!(divergence(&x, &x), None);
        let y = vec![("start", a), ("movement", b), ("combat", b)];
        assert_eq!(divergence(&x, &y), Some(("movement", vec!["players"])));
    }
}
