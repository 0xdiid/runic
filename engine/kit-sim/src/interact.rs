//! Where a clicked target is reached from (`LocInteractionHandler.selectLocRouteStrategy`, the
//! NPC and player adjacency checks) and the engine's own ground item "Take"
//! (`GroundItemHandler.attemptTakeGroundItem`).

use kit_ground::{PickupError, Tile, Viewer};
use kit_world::RouteStrategy;
use kit_world::flag::OBJECT;
use serde_json::Value as Json;

use crate::dispatch::{Data, WorldHost};
use crate::world::World;

/// Cardinally next to an actor of `size` at `(x, y)`, no walls between.
pub(crate) fn beside(x: i32, y: i32, size: i32) -> RouteStrategy {
    RouteStrategy::RectAdjacent {
        x,
        y,
        width: size.max(1),
        height: size.max(1),
        allow_overlap: false,
        allow_large_diagonal: false,
        block_access: 0,
    }
}

impl World {
    /// Presence in this player's scope and plane, including an absent cache transform.
    pub(crate) fn npc_visible_to(&self, player: u32, npc: u32) -> bool {
        let (Some(p), Some(actor), Some(definition)) = (
            self.players.get(&player),
            self.npc_world.npcs.get(&npc),
            self.npcs.get(&npc),
        ) else {
            return false;
        };
        let view = self.content.world_view(player);
        p.actor.level == actor.actor.level
            && self.content.npcs.get(&npc).map_or(view == -1, |c| {
                c.world_view == view && c.owner.is_none_or(|owner| owner == player)
            })
            && self
                .npc_shown_type(Some(player), definition.spawn.type_id)
                .is_some()
    }

    /// The NPC type `player` sees for `type_id`: multinpc transforms resolve on the player's
    /// vars (`resolveNpcOptionByOpNum`); none when the transform shows nothing.
    pub fn npc_shown_type(&self, player: Option<u32>, type_id: i64) -> Option<i64> {
        let vars = player
            .and_then(|p| self.players.get(&p))
            .map(|p| &p.record.vars);
        let mut id = type_id;
        // A transform chain is a few links long; the cap stops a cyclic cache entry.
        for _ in 0..8 {
            let Some(t) = self
                .rules
                .npc_ops
                .get(&id)
                .filter(|t| !t.transforms.is_empty())
            else {
                return Some(id);
            };
            let value = match (t.transform_varbit, t.transform_varp, vars) {
                (b, _, Some(v)) if b >= 0 => v.varbit(&self.rules.items, b as u32),
                (_, p, Some(v)) if p >= 0 => v.varp(p as u32),
                (b, p, None) if b >= 0 || p >= 0 => 0,
                _ => -1,
            };
            id = i64::from(t.transform(value)?);
        }
        None
    }

    /// The five op labels of `type_id` as `player` sees them: the cache type, else the
    /// pack's `npcTypes` table.
    pub fn npc_ops(&self, player: Option<u32>, type_id: i64) -> Vec<Option<String>> {
        let Some(id) = self.npc_shown_type(player, type_id) else {
            return vec![None; 5];
        };
        let labels = match self.rules.npc_ops.get(&id) {
            Some(t) => t.actions.to_vec(),
            None => self
                .rules
                .npc_types
                .get(&id)
                .map(|t| t.options.clone())
                .unwrap_or_default(),
        };
        let mut labels: Vec<Option<String>> = labels
            .into_iter()
            .map(|l| l.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()))
            .collect();
        labels.resize(5, None);
        labels
    }

    /// Op `op` (1-5) of NPC type `type_id` for `player`.
    pub fn npc_option(&self, player: u32, type_id: i64, op: u8) -> Option<String> {
        let i = usize::from(op).checked_sub(1)?;
        self.npc_ops(Some(player), type_id)
            .into_iter()
            .nth(i)
            .flatten()
    }
}

/// Route using the validated effective source's dimensions, shape and orientation.
pub(crate) fn placed_loc_route(
    data: &mut Data,
    placement: kit_world::LocPlacement,
    action: Option<&str>,
    door: bool,
) -> (RouteStrategy, (i32, i32)) {
    let (id, x, y) = (i64::from(placement.id), placement.x, placement.y);
    let def = data.loc(id);
    let n = |k: &str, d: i64| def[k].as_i64().unwrap_or(d) as i32;
    let (sx, sy, clip) = (n("sizeX", 1).max(1), n("sizeY", 1).max(1), n("clipType", 2));
    let (w, h) = if placement.rotation & 1 == 1 {
        (sy, sx)
    } else {
        (sx, sy)
    };
    let mask = def["blockAccess"].as_i64().unwrap_or(0);
    let block_access = rotate_block_access(mask as i32, placement.rotation);
    let types: Vec<i64> = def["types"]
        .as_array()
        .map(|t| t.iter().filter_map(Json::as_i64).collect())
        .filter(|t: &Vec<i64>| !t.is_empty())
        .unwrap_or_else(|| vec![10]);
    let face = (x + (w >> 1), y + (h >> 1));
    let rect = |overlap, block_access| RouteStrategy::RectAdjacent {
        x,
        y,
        width: w,
        height: h,
        allow_overlap: overlap,
        allow_large_diagonal: false,
        block_access,
    };
    let inside = RouteStrategy::Rect {
        x,
        y,
        width: w,
        height: h,
    };
    let wallish = (0..=9).contains(&placement.shape);
    let route = if wallish && door {
        RouteStrategy::CardinalAdjacent {
            x,
            y,
            width: w,
            height: h,
            allow_overlap: true,
        }
    } else if !door && matches!(placement.shape, 0..=3 | 6..=9) {
        // Straight decorations (4, 5) remain reachable from beside their tile.
        // The placed shape, as the client routes it.
        RouteStrategy::WallLoc {
            x,
            y,
            shape: placement.shape,
            rotation: placement.rotation,
        }
    } else if wallish {
        rect(false, 0)
    } else if clip == 0 {
        // An op label (a multiloc's comes from its transform) is an action too.
        let has_actions = action.is_some()
            || def["actions"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v.as_str().is_some_and(|s| !s.is_empty())));
        if types.contains(&kit_world::shape::FLOOR_DECORATION.into()) || !has_actions {
            inside
        } else {
            rect(true, 0)
        }
    } else {
        rect(false, block_access)
    };
    (route, face)
}

/// rsmod `RouteStrategy.rotate`: the N/E/S/W bits turned clockwise `rotation` times.
fn rotate_block_access(mask: i32, rotation: i32) -> i32 {
    let (m, r) = (mask & 0xf, rotation & 3);
    ((m << r) & 0xf) | (m >> (4 - r))
}

/// A ground item on a blocked tile (a table) is taken from beside it.
pub(crate) fn ground_route(
    world: &mut World,
    player: u32,
    (x, y, level): (i32, i32, i32),
) -> RouteStrategy {
    if crate::entities::with_view(world, player, |w| on_table(w, (x, y, level))) {
        beside(x, y, 1)
    } else {
        RouteStrategy::Exact { x, y }
    }
}

fn on_table(world: &World, (x, y, level): (i32, i32, i32)) -> bool {
    world.collision.flag_at(x, y, level).unwrap_or(0) & OBJECT != 0
}

/// `attemptTakeGroundItem` without the gamemode pickup limit and item storage hooks.
pub(crate) fn take(
    host: &mut WorldHost,
    player: u32,
    item: i64,
    stack: u32,
    tile: (i32, i32, i32),
    limit: i64,
    plan: Option<&crate::content::GroundPickupPlan>,
) {
    let tick = host.tick as i64;
    let Some(p) = host.world.players.get(&player) else {
        return;
    };
    let (px, py, pl) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
    let viewer = Viewer {
        id: i64::from(player),
        tile: Tile {
            x: px,
            y: py,
            level: pl,
        },
        world_view: host.world.content.player(player).world_view as i32,
    };
    let at = Tile {
        x: tile.0,
        y: tile.1,
        level: tile.2,
    };
    let target = host
        .world
        .ground
        .pickup_target(&viewer, at, item as i32, stack, None, tick)
        .map(|(s, q)| (s.quantity, s.state, q, crate::services::ground_json(s)));
    let mut committed = false;
    let mut discarded = 0;
    let taken = target.and_then(|(stack_qty, state, quantity, expected)| {
        let p = &host.world.players[&player];
        if let Some(plan) = plan {
            let eligible = quantity.min(limit).min(stack_qty).max(0);
            let stored = plan.storage.as_ref().map_or(0, |s| s.quantity);
            if stored > eligible {
                return Err(PickupError::Invalid);
            }
            let excess = if plan.discard_excess {
                stack_qty - eligible
            } else {
                0
            };
            if eligible == 0 && excess == 0 {
                return Err(PickupError::AlreadyHave);
            }
            let mut draft = p.record.inventory.clone();
            let amount = if eligible > stored {
                draft
                    .add(
                        &host.world.rules.items,
                        item,
                        eligible - stored,
                        false,
                        state,
                    )
                    .map_err(|_| PickupError::InventoryFull)?
            } else {
                0
            };
            if eligible > 0 && amount == 0 && stored == 0 {
                return Err(PickupError::InventoryFull);
            }
            let mut options = serde_json::json!({"discard":excess});
            if let Some(storage) = &plan.storage {
                options["storage"] =
                    serde_json::to_value(storage).map_err(|_| PickupError::Invalid)?;
            }
            match kit_content::Host::call(
                host,
                "groundItems.collect",
                &[
                    serde_json::json!({"$player":player}),
                    expected,
                    amount.into(),
                    options,
                ],
            ) {
                Ok(receipt)
                    if receipt["collected"].as_i64() == Some(amount)
                        && receipt["discarded"].as_i64() == Some(excess)
                        && receipt["stored"].as_i64().unwrap_or(0) == stored =>
                {
                    committed = true;
                    discarded = excess;
                    return Ok(amount + stored);
                }
                _ => return Err(PickupError::Gone),
            }
        }
        let fits = p
            .record
            .inventory
            .can_store(&host.world.rules.items, item as i32);
        let amount = kit_ground::pickup_amount(
            quantity,
            limit,
            stack_qty,
            if !fits {
                0
            } else if state.is_some() {
                1
            } else {
                kit_items::MAX_STACK
            },
        )?;
        match host.inv_add(player, item, amount, false, state) {
            Ok(n) if n > 0 => Ok(n),
            _ => Err(PickupError::InventoryFull),
        }
    });
    let added = match taken {
        Ok(n) => n,
        Err(e) => {
            let text = match e {
                PickupError::CantReach => "You can't reach that.",
                PickupError::TooFar => "You are too far away to pick that up.",
                PickupError::Gone => "Too late - it's gone!",
                PickupError::AlreadyHave => "You already have one of those.",
                PickupError::InventoryFull => "Your inventory is too full to pick that up.",
                PickupError::Invalid => return,
            };
            host.chat(player, "game", text);
            return;
        }
    };
    if !committed {
        host.world
            .ground
            .remove(stack, added, tick, Some(i64::from(player)));
    }
    if discarded > 0
        && let Some(text) = plan.and_then(|p| p.discard_message.as_deref())
    {
        host.chat(player, "game", text);
    }
    if committed
        && let Some(message) = plan
            .and_then(|p| p.storage.as_ref())
            .and_then(|p| p.message.as_deref())
    {
        host.chat(player, "game", message);
    }
    if added == 0 {
        return;
    }
    let (anims, sound) = (
        host.world.rules.ids.anims,
        host.world.rules.ids.sounds.pickup,
    );
    let seq = if on_table(host.world, tile) {
        anims.pickup_table
    } else {
        anims.pickup_floor
    };
    let p = host.world.players.get_mut(&player).unwrap();
    if (px, py) != (tile.0, tile.1) {
        let rot = crate::views::face_angle((p.actor.sub_x(), p.actor.sub_y()), (tile.0, tile.1));
        p.face(rot);
    }
    p.queue_seq(seq, 0, false);
    let me = serde_json::json!({ "$player": player });
    let _ = kit_content::Host::call(host, "sound.play", &[me, sound.into()]);
    host.world.ground_views.force_snapshot(i64::from(player));
}

#[cfg(test)]
mod route_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn loc_routes_use_mapped_placement_and_restore_ambient_scope() {
        let mut world = World::new(
            "loc-route".into(),
            0,
            [0; 32],
            0,
            Default::default(),
            kit_world::CollisionWorld::new(),
            Vec::new(),
            crate::ruleset::default_rules(),
        );
        let mut data = Data::default();
        data.locs.insert(
            100,
            json!({"sizeX":2,"sizeY":1,"clipType":2,"blockAccess":2}),
        );
        let placement = kit_world::LocPlacement {
            id: 100,
            x: 2,
            y: 2,
            level: 0,
            shape: 10,
            rotation: 1,
        };
        data.placements.insert((10, 20), vec![placement]);
        // A conflicting overworld object at the destination must not supply orientation.
        data.placements.insert(
            (50, 50),
            vec![kit_world::LocPlacement {
                x: 50,
                y: 50,
                rotation: 0,
                ..placement
            }],
        );
        let mut template = vec![vec![vec![-1i64; 13]; 13]; 4];
        template[0][6][6] = (80 << 14) | (160 << 3);
        world.content.set_world_view(1, 7);
        world.content.instances.insert(
            1,
            crate::host::Instance {
                world_view: 7,
                base: (3200, 3200),
                template: json!(template),
                exit: None,
                death_recovery: None,
                shared: None,
                locs: Vec::new(),
                scene: None,
            },
        );
        let ambient = world.collision.scope();
        let effective = data
            .placement_in_view(&world, 1, 100, (3250, 3250, 0))
            .unwrap();
        let (route, face) = placed_loc_route(&mut data, effective, None, false);
        assert!(
            matches!(
                route,
                RouteStrategy::RectAdjacent {
                    width: 1,
                    height: 2,
                    block_access: 4,
                    ..
                }
            ),
            "{route:?}"
        );
        assert_eq!(face, (3250, 3251));
        assert_eq!(world.collision.scope(), ambient);

        data.placements.get_mut(&(10, 20)).unwrap()[0].shape = 0;
        let effective = data
            .placement_in_view(&world, 1, 100, (3250, 3250, 0))
            .unwrap();
        let (route, _) = placed_loc_route(&mut data, effective, None, false);
        assert!(matches!(
            route,
            RouteStrategy::WallLoc {
                shape: 0,
                rotation: 1,
                ..
            }
        ));
        assert_eq!(world.collision.scope(), ambient);

        // Unmapped spawned geometry uses the selected scene's footprint, not ambient flags.
        data.placements.clear();
        let mut view = kit_world::ViewCollision::default();
        view.tiles.insert((0, 3250, 3250), OBJECT);
        view.tiles.insert((0, 3250, 3251), OBJECT);
        view.tiles.insert((0, 3251, 3250), 0);
        world.collision.instances.insert(7, view);
        assert!(matches!(
            ground_route(&mut world, 1, (3250, 3250, 0)),
            RouteStrategy::RectAdjacent { .. }
        ));
        assert_eq!(world.collision.scope(), ambient);
        assert!(matches!(
            ground_route(&mut world, 1, (3251, 3250, 0)),
            RouteStrategy::Exact { .. }
        ));
        world
            .collision
            .scoped
            .entry((7, 1))
            .or_default()
            .add_flags(3251, 3250, 0, OBJECT);
        assert!(matches!(
            ground_route(&mut world, 1, (3251, 3250, 0)),
            RouteStrategy::RectAdjacent { .. }
        ));
        world.content.set_world_view(2, 7);
        assert!(matches!(
            ground_route(&mut world, 2, (3251, 3250, 0)),
            RouteStrategy::Exact { .. }
        ));
        assert_eq!(world.collision.scope(), ambient);
        world.collision.scoped.clear();
        // Collision cannot override the orientation of a verified authored spawn.
        let (route, _) = placed_loc_route(
            &mut data,
            kit_world::LocPlacement {
                x: 3250,
                y: 3250,
                rotation: 0,
                ..placement
            },
            None,
            false,
        );
        assert!(
            matches!(
                route,
                RouteStrategy::RectAdjacent {
                    width: 2,
                    height: 1,
                    ..
                }
            ),
            "{route:?}"
        );
        assert_eq!(world.collision.scope(), ambient);
    }
}
