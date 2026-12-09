//! Ground items: the store at genesis, drops and death piles, and each player's
//! `ground_items` stream (`GroundItemHandler.maybeSendGroundItemSnapshot`).

use std::collections::BTreeMap;

use kit_ground::{Frame, Ground, Payload, Viewer};
use kit_protocol::wire::{GroundItems, GroundStack, LevelTile, ServerMessage};

use crate::rules::SimRules;
use crate::world::{Outbox, World};

/// The store as the server boots it: every static spawn, in registration order.
pub(crate) fn genesis(rules: &SimRules, tick: i64) -> Ground {
    let items: BTreeMap<_, _> = rules
        .item_rules
        .iter()
        .map(|(&id, r)| (id, r.ground))
        .collect();
    let mut ground = Ground::new(items);
    ground.rules = rules.constants.ground;
    for s in &rules.ground_statics {
        ground.register_static(s, tick);
    }
    ground
}

fn stack(p: &Payload) -> GroundStack {
    GroundStack {
        id: i64::from(p.id),
        item_id: i64::from(p.item_id),
        quantity: p.quantity,
        tile: LevelTile {
            x: i64::from(p.tile.x),
            y: i64::from(p.tile.y),
            level: i64::from(p.tile.level),
        },
        created_tick: Some(p.created_tick),
        private_until_tick: p.private_until,
        expires_tick: p.expires,
        owner_id: p.owner,
        is_private: p.is_private,
        ownership: Some(i64::from(p.ownership)),
    }
}

/// Every connected player's snapshot or delta, in player order.
pub(crate) fn broadcast(world: &mut World, tick: u64, out: &mut Outbox) {
    for p in world.players.values().filter(|p| p.connected()) {
        let viewer = Viewer {
            id: i64::from(p.id),
            tile: kit_ground::Tile {
                x: p.actor.tile_x,
                y: p.actor.tile_y,
                level: p.actor.level,
            },
            world_view: -1,
        };
        let msg = match world
            .ground_views
            .frame(&world.ground, &viewer, tick as i64)
        {
            Some(Frame::Snapshot { serial, stacks }) => GroundItems::Snapshot {
                serial: serial as i64,
                stacks: stacks.iter().map(stack).collect(),
            },
            Some(Frame::Delta {
                serial,
                upserts,
                removes,
            }) => GroundItems::Delta {
                serial: serial as i64,
                upserts: upserts.iter().map(stack).collect(),
                removes: removes.iter().map(|&r| i64::from(r)).collect(),
            },
            None => continue,
        };
        out.send(p.id, "ground_items", &ServerMessage::GroundItems(msg));
    }
}
