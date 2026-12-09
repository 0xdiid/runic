//! World-event bindings the engine fires itself: zone and region transitions after movement
//! (`ZoneTriggerService`) and the synchronous NPC combat scripts (`runNpcPreDeath`,
//! `runNpcAttack`, `runNpcMagicHit`).

use std::collections::{BTreeMap, BTreeSet};

use kit_content::{BindingId, Outcome, Registry, ZoneDefinition, ZoneEventType};
use kit_core::Lethal;
use kit_core::TickContext;
use serde_json::{Value as Json, json};

use super::KitContent;
use crate::world::World;

/// (x, y, level, world view).
type ZoneTile = (i32, i32, i32, i64);

/// A zone over more regions than this is checked on every move instead of indexed.
const WIDE_ZONE_REGIONS: i64 = 64;

/// Zone definitions bucketed by 64x64 region, rebuilt when the registry's zones change.
#[derive(Default)]
pub struct ZoneIndex {
    generation: Option<u64>,
    defs: Vec<ZoneDefinition>,
    by_region: BTreeMap<i32, Vec<usize>>,
    wide: Vec<usize>,
}

impl ZoneIndex {
    fn refresh(&mut self, reg: &Registry) {
        if self.generation == Some(reg.zone_generation()) {
            return;
        }
        *self = Self {
            generation: Some(reg.zone_generation()),
            defs: reg.zone_definitions().into_iter().cloned().collect(),
            ..Self::default()
        };
        for (i, z) in self.defs.iter().enumerate() {
            let (rx, ry) = (
                (z.min_x >> 6)..=(z.max_x >> 6),
                (z.min_y >> 6)..=(z.max_y >> 6),
            );
            let span = (rx.end() - rx.start() + 1) * (ry.end() - ry.start() + 1);
            if span > WIDE_ZONE_REGIONS {
                self.wide.push(i);
                continue;
            }
            for x in rx {
                for y in ry.clone() {
                    let id = ((x << 8) | y) as i32;
                    self.by_region.entry(id).or_default().push(i);
                }
            }
        }
    }

    /// Zones that could hold any of `tiles`, in definition order.
    fn near(&self, tiles: impl Iterator<Item = ZoneTile>) -> BTreeSet<usize> {
        let mut out: BTreeSet<usize> = self.wide.iter().copied().collect();
        for t in tiles {
            if let Some(b) = self.by_region.get(&region_id(t)) {
                out.extend(b);
            }
        }
        out
    }
}

fn region_id(t: ZoneTile) -> i32 {
    ((t.0 >> 6) << 8) | (t.1 >> 6)
}

fn contains(z: &ZoneDefinition, t: ZoneTile) -> bool {
    let (x, y, level) = (i64::from(t.0), i64::from(t.1), i64::from(t.2));
    x >= z.min_x
        && x <= z.max_x
        && y >= z.min_y
        && y <= z.max_y
        && z.levels.as_ref().is_none_or(|l| l.contains(&level))
        && z.world_view_ids.as_ref().is_none_or(|w| w.contains(&t.3))
}

fn tile_json(t: ZoneTile) -> Json {
    json!({ "x": t.0, "y": t.1, "level": t.2, "worldViewId": t.3 })
}

fn zone_json(z: &ZoneDefinition) -> Json {
    let mut j = json!({ "id": z.id, "minX": z.min_x, "maxX": z.max_x, "minY": z.min_y,
                        "maxY": z.max_y, "trackTraversal": z.track_traversal });
    if let Some(l) = &z.levels {
        j["levels"] = json!(l);
    }
    if let Some(w) = &z.world_view_ids {
        j["worldViewIds"] = json!(w);
    }
    j
}

impl KitContent {
    /// `ZoneTriggerService.processAfterMovement`: region leave/enter, then each zone's
    /// exit/enter and step, queued for the scripts phase. The first call after login only
    /// enters the zones the player stands in.
    pub(super) fn zone_triggers(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        before: (i32, i32, i32),
        steps: &[(i32, i32, i32)],
        teleported: bool,
    ) {
        let Some(p) = world.players.get(&player) else {
            return;
        };
        let wv = world.content.world_view(player);
        let a = &p.actor;
        let current = (a.tile_x, a.tile_y, a.level, wv);
        let cp = world.content.player(player);
        let initial = cp.zone_tile.is_none();
        let previous = cp
            .zone_tile
            .replace(current)
            .unwrap_or((before.0, before.1, before.2, wv));
        let traversed: Vec<ZoneTile> =
            if !teleported && previous.3 == current.3 && previous.2 == current.2 {
                steps.iter().map(|&(x, y, l)| (x, y, l, wv)).collect()
            } else {
                Vec::new()
            };
        let moved = previous != current;
        if !initial && !moved && traversed.is_empty() {
            return;
        }
        let reg = self.sandbox.registry();
        let mut queued: Vec<(BindingId, Json)> = Vec::new();
        let (prev_json, cur_json) = (tile_json(previous), tile_json(current));
        let (from, to) = (region_id(previous), region_id(current));
        if moved && (from != to || previous.2 != current.2 || previous.3 != current.3) {
            for (region, ty) in [(from, "leave"), (to, "enter")] {
                // -1 (`ANY_REGION_ID`) handles every region.
                let any = reg.region_handlers(-1);
                for b in reg
                    .region_handlers(i64::from(region))
                    .into_iter()
                    .chain(any)
                {
                    queued.push((
                        b,
                        json!({ "regionId": region, "type": ty,
                        "previous": prev_json, "current": cur_json }),
                    ));
                }
            }
        }
        self.zones.refresh(&reg);
        let near = self.zones.near(
            std::iter::once(current)
                .chain((!initial).then_some(previous))
                .chain(traversed.iter().copied()),
        );
        let traversed_json: Vec<Json> = traversed.iter().map(|&t| tile_json(t)).collect();
        for i in near {
            let z = &self.zones.defs[i];
            let was = !initial && contains(z, previous);
            let is = contains(z, current);
            let mut kinds = Vec::new();
            match (was, is) {
                (true, false) => kinds.push(("exit", ZoneEventType::Exit)),
                (false, true) => kinds.push(("enter", ZoneEventType::Enter)),
                _ => {}
            }
            let stepped = moved || !traversed.is_empty();
            let crossed = z.track_traversal && traversed.iter().any(|&t| contains(z, t));
            if stepped && (is || crossed) {
                kinds.push(("step", ZoneEventType::Step));
            }
            for (ty, kind) in kinds {
                if let Some(b) = reg.find_zone_handler(&z.id, kind) {
                    queued.push((
                        b,
                        json!({ "zone": zone_json(z), "type": ty,
                        "previous": prev_json, "current": cur_json, "traversed": traversed_json }),
                    ));
                }
            }
        }
        drop(reg);
        for (b, fields) in queued {
            let event = Self::event(ctx, player, fields);
            self.schedule(world, ctx, player, b, event);
        }
    }

    /// `findX(npc.id) ?? findX(npc.typeId)`: TypeScript looks up the instance id first.
    fn npc_hook(
        &self,
        world: &World,
        npc: u32,
        find: fn(&Registry, i64) -> Option<BindingId>,
    ) -> Option<BindingId> {
        let reg = self.sandbox.registry();
        find(&reg, i64::from(npc)).or_else(|| {
            world
                .npcs
                .get(&npc)
                .and_then(|n| find(&reg, n.spawn.type_id))
        })
    }

    /// A synchronous handler's return value; a returned script is dropped (`the hook must
    /// be synchronous`).
    fn sync_hook(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        binding: BindingId,
        event: Json,
    ) -> Json {
        let out = self.run(world, ctx, |sb, h, t| sb.invoke(binding, &event, h, t));
        let v = match out {
            Some(Outcome::Value(v)) => v,
            Some(Outcome::Script(s)) => {
                self.sandbox.drop_script(s);
                Json::Null
            }
            None => Json::Null,
        };
        self.drain(world, ctx);
        v
    }

    pub(super) fn npc_pre_death(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc: u32,
        killer: Option<u32>,
        hit: Json,
    ) -> Lethal {
        let Some(b) = self.npc_hook(world, npc, Registry::find_npc_pre_death) else {
            return Lethal::Allow;
        };
        let mut e = json!({ "$event": 1, "tick": ctx.tick, "npc": { "$npc": npc }, "hit": hit });
        if let Some(k) = killer {
            e["killer"] = json!({ "$player": k });
            e["killerPlayerId"] = json!(k);
        }
        match self.sync_hook(world, ctx, b, e).as_str() {
            Some("prevent_all_damage") => Lethal::PreventAll,
            Some("prevent") => Lethal::Survive,
            _ => Lethal::Allow,
        }
    }

    pub(super) fn npc_attack(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc: u32,
        target: u32,
        attack: Json,
    ) -> bool {
        let Some(b) = self.npc_hook(world, npc, Registry::find_npc_attack) else {
            return false;
        };
        let e = json!({ "$event": 1, "tick": ctx.tick, "npc": { "$npc": npc },
                        "target": { "$player": target }, "attack": attack });
        self.sync_hook(world, ctx, b, e).as_str() == Some("prevent")
    }

    pub(super) fn npc_magic_hit(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        npc: u32,
        spell: i32,
        damage: i64,
    ) {
        let Some(b) = self.npc_hook(world, npc, Registry::find_npc_magic_hit) else {
            return;
        };
        let e = Self::event(
            ctx,
            player,
            json!({ "npc": { "$npc": npc }, "spellId": spell, "damage": damage }),
        );
        self.sync_hook(world, ctx, b, e);
    }
}
