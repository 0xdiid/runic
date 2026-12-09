//! Named content actors and replacement lifetimes, without a game pack or cache.
use kit_content::Host;
use kit_sim::{Data, SimRules, World, WorldHost, default_rules};
use kit_world::CollisionWorld;
use serde_json::{Value as Json, json};

fn world() -> World {
    World::new(
        "slots".into(),
        0,
        [0; 32],
        0,
        SimRules::default(),
        CollisionWorld::new(),
        vec![],
        default_rules(),
    )
}
fn call(w: &mut World, tick: u64, method: &str, args: &[Json]) -> Result<Json, String> {
    WorldHost {
        world: w,
        data: &mut Data::default(),
        tick,
        cycling: None,
    }
    .call(method, args)
}
fn spawn(w: &mut World, key: &str, scope: i64, owner: Option<u32>) -> Json {
    call(w, 7, "npcs.spawn", &[json!({"id":123,"x":20,"y":30,"level":0,"sourceKey":key,"worldViewId":scope,"ownerPlayerId":owner})]).unwrap()
}
fn id(actor: &Json) -> u32 {
    actor["$npc"].as_u64().unwrap() as u32
}

#[test]
fn named_npc_slots_are_exactly_scoped_and_released_by_removal() {
    let mut w = world();
    let shared = spawn(&mut w, "slot", -1, None);
    let private = spawn(&mut w, "slot", 7, None);
    let owned = spawn(&mut w, "slot", -1, Some(9));
    assert_ne!(shared, private);
    assert_ne!(shared, owned);
    assert!(spawn(&mut w, "slot", -1, None).is_null());
    assert_eq!(w.npcs.len(), 3);
    for (scope, owner, expected) in [
        (-1, None, &shared),
        (7, None, &private),
        (-1, Some(9), &owned),
    ] {
        assert_eq!(
            &call(
                &mut w,
                8,
                "npcs.findBySource",
                &[json!("slot"), json!(scope), json!(owner)]
            )
            .unwrap(),
            expected
        );
    }
    assert!(
        call(&mut w, 8, "npcs.findBySource", &[json!("slot"), json!(8)])
            .unwrap()
            .is_null()
    );
    assert_eq!(
        call(&mut w, 8, "npc.sourceKey", std::slice::from_ref(&shared)).unwrap(),
        json!("slot")
    );
    assert_eq!(
        call(&mut w, 8, "npc.createdTick", std::slice::from_ref(&shared)).unwrap(),
        json!(7)
    );
    call(&mut w, 8, "npcs.remove", &[json!(id(&shared))]).unwrap();
    let replacement = spawn(&mut w, "slot", -1, None);
    assert!(!replacement.is_null());
    assert_eq!(w.npcs.len(), 3);
    assert_eq!(
        call(&mut w, 8, "npcs.findBySource", &[json!("slot"), json!(-1)]).unwrap(),
        replacement
    );
}

#[test]
fn invalid_source_names_and_coordinates_refuse_before_allocating() {
    let mut w = world();
    for key in ["".to_owned(), "bad\0key".to_owned(), "é".repeat(257)] {
        assert!(spawn(&mut w, &key, -1, None).is_null());
        assert!(call(&mut w, 0, "npcs.findBySource", &[json!(key), json!(-1)]).is_err());
    }
    for extra in [
        json!({"sourceKey":23}),
        json!({"x":2147483648_i64}),
        json!({"spawnOrigin":{"x":1,"y":2}}),
    ] {
        let mut config = json!({"id":123,"x":20,"y":30,"level":0});
        config
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert!(call(&mut w, 0, "npcs.spawn", &[config]).unwrap().is_null());
    }
    assert!(w.npcs.is_empty());
    assert!(!spawn(&mut w, &"é".repeat(128), -1, None).is_null());
}

#[test]
fn replacement_preserves_current_pose_home_slot_scope_and_roaming_policy() {
    let mut w = world();
    let actor = call(
        &mut w,
        5,
        "npcs.spawn",
        &[json!({"id":123,"x":20,"y":30,"level":1,
        "spawnOrigin":{"x":10,"y":12,"level":0},"wanderRadius":50,"direction":512,
        "sourceKey":"phase","worldViewId":7,"ownerPlayerId":9,"respawn":true})],
    )
    .unwrap();
    let old = id(&actor);
    assert_eq!(
        call(&mut w, 5, "npc.position.x", std::slice::from_ref(&actor)).unwrap(),
        json!(20)
    );
    assert_eq!(
        call(&mut w, 5, "npc.spawn.x", std::slice::from_ref(&actor)).unwrap(),
        json!(10)
    );
    let mut prototype = w.npcs[&old].spawn.clone();
    prototype.size = 2;
    prototype.hp = 50;
    prototype.hp_max = 50;
    w.rules.npc_spawn_types.insert(124, prototype);
    w.content
        .npcs
        .get_mut(&old)
        .unwrap()
        .attributes
        .insert("old-form".into(), json!(true));
    let new = call(
        &mut w,
        20,
        "npcs.replace",
        &[actor.clone(), json!(124), json!(30)],
    )
    .unwrap();
    let next = id(&new);
    assert_ne!(next, old);
    assert!(!w.npcs.contains_key(&old));
    assert_eq!(w.npcs.len(), 1);
    let meta = &w.npcs[&next].spawn;
    assert_eq!(
        (meta.x, meta.y, meta.level, meta.wander_radius, meta.size),
        (10, 12, 0, 50, 2)
    );
    let npc = &w.npc_world.npcs[&next];
    assert_eq!(
        (
            npc.actor.tile_x,
            npc.actor.tile_y,
            npc.actor.level,
            npc.actor.rot
        ),
        (20, 30, 1, 512)
    );
    assert_eq!(
        (npc.spawn_x, npc.spawn_y, npc.spawn_level, npc.wander_radius),
        (10, 12, 0, 50)
    );
    assert!(!npc.stationary);
    let c = &w.content.npcs[&next];
    assert_eq!(
        (
            c.world_view,
            c.owner,
            c.created_tick,
            c.expires,
            c.transient
        ),
        (7, Some(9), 20, Some(50), false)
    );
    assert!(c.attributes.is_empty());
    assert_eq!(c.source_key.as_deref(), Some("phase"));
    assert_eq!(
        call(
            &mut w,
            21,
            "npcs.findBySource",
            &[json!("phase"), json!(7), json!(9)]
        )
        .unwrap(),
        new
    );
    assert!(call(&mut w, 21, "npcs.replace", &[actor, json!(125)]).is_err());
    assert_eq!(w.npcs.len(), 1);
}

#[test]
fn replacement_allocation_refusal_does_not_retire_the_original() {
    let mut w = world();
    let actor = spawn(&mut w, "last-life", -1, None);
    let old = id(&actor);
    let max_generation = 9_007_199_254_740_991;
    w.content.npcs.get_mut(&old).unwrap().generation = max_generation;
    // Occupied metadata also reserves dormant actors' network indexes. Give the
    // old actor its final representable life: removing it first would leave no
    // legal replacement index and silently destroy it.
    let template = w.npcs[&old].clone();
    for candidate in 1..u16::MAX as u32 {
        if candidate != old {
            let mut reserved = template.clone();
            reserved.spawn.id = candidate;
            w.npcs.insert(candidate, reserved);
        }
    }
    let before = serde_json::to_value(&w.content.npcs[&old]).unwrap();
    assert!(
        call(&mut w, 20, "npcs.replace", &[actor.clone(), json!(124)])
            .unwrap()
            .is_null()
    );
    assert!(w.npcs.contains_key(&old));
    assert!(w.npc_world.npcs.contains_key(&old));
    assert_eq!(w.npcs.len(), u16::MAX as usize - 1);
    assert_eq!(serde_json::to_value(&w.content.npcs[&old]).unwrap(), before);
    assert_eq!(
        call(
            &mut w,
            21,
            "npcs.findBySource",
            &[json!("last-life"), json!(-1)]
        )
        .unwrap(),
        actor
    );
}

#[test]
fn invalid_replacement_prototype_preserves_original_and_named_slot() {
    let mut w = world();
    let actor = spawn(&mut w, "phase", -1, None);
    for prototype in [-1_i64, 2147483648] {
        assert!(
            call(
                &mut w,
                20,
                "npcs.replace",
                &[actor.clone(), json!(prototype)]
            )
            .is_err()
        );
        assert_eq!(w.npcs.len(), 1);
        assert!(w.npcs.contains_key(&id(&actor)));
    }
}

#[test]
fn named_actor_metadata_survives_world_snapshot_and_legacy_fields_default_safely() {
    let mut w = world();
    let actor = spawn(&mut w, "persistent", 7, Some(9));
    let npc = id(&actor);
    let saved = w.snapshot(&Default::default(), [0; 3]);
    w.restore(&saved).unwrap();
    assert_eq!(
        call(
            &mut w,
            10,
            "npcs.findBySource",
            &[json!("persistent"), json!(7), json!(9)]
        )
        .unwrap(),
        actor
    );
    assert_eq!(
        call(&mut w, 10, "npc.createdTick", std::slice::from_ref(&actor)).unwrap(),
        json!(7)
    );
    let mut legacy = serde_json::to_value(&w.content.npcs[&npc]).unwrap();
    legacy.as_object_mut().unwrap().remove("source_key");
    legacy.as_object_mut().unwrap().remove("created_tick");
    w.content
        .npcs
        .insert(npc, serde_json::from_value(legacy).unwrap());
    assert_eq!(
        call(&mut w, 10, "npc.createdTick", std::slice::from_ref(&actor)).unwrap(),
        json!(0)
    );
    assert!(
        call(&mut w, 10, "npc.sourceKey", &[actor])
            .unwrap()
            .is_null()
    );
}

#[test]
fn dormant_named_actor_reserves_its_slot_and_ambiguous_checkpoints_refuse_lookup() {
    let mut w = world();
    let actor = call(
        &mut w,
        7,
        "npcs.spawn",
        &[json!({"id":123,"x":20,"y":30,"level":0,"sourceKey":"dormant","respawn":true})],
    )
    .unwrap();
    assert_eq!(
        call(
            &mut w,
            8,
            "npcs.despawnForRespawn",
            &[actor.clone(), json!(5)]
        )
        .unwrap(),
        json!(true)
    );
    assert_eq!(
        call(
            &mut w,
            8,
            "npcs.findBySource",
            &[json!("dormant"), json!(-1)]
        )
        .unwrap(),
        actor
    );
    assert!(spawn(&mut w, "dormant", -1, None).is_null());
    let other = spawn(&mut w, "other", -1, None);
    w.content.npcs.get_mut(&id(&other)).unwrap().source_key = Some("dormant".into());
    assert!(
        call(
            &mut w,
            8,
            "npcs.findBySource",
            &[json!("dormant"), json!(-1)]
        )
        .is_err()
    );
}

#[test]
fn replacement_preserves_companion_and_instance_membership() {
    use kit_core::{InputKind, InputRecord, JournalEntry};
    use kit_protocol::{codec::encode, wire::Upstream};
    use kit_sim::{MemStore, NoContent};
    let mut w = world();
    // Login needs the fixture's complete skill/equipment schema; actor slot
    // behavior itself remains independent of a game pack or cache.
    let fixture: Json = serde_json::from_str(include_str!("../../fixtures/sim-walk.json")).unwrap();
    w.rules = SimRules::from_json(&fixture["rules"]).unwrap();
    let mut store = MemStore::default();
    let name = "owner";
    let mut bytes = vec![name.len() as u8];
    bytes.extend(name.as_bytes());
    bytes.extend(encode(&Upstream::Handshake { client_type: 0 }));
    let entry = JournalEntry::new(
        w.id.clone(),
        1,
        vec![InputRecord {
            kind: InputKind::WorldEntry,
            player_id: 0,
            bytes,
        }],
    );
    w.tick(&entry, &mut store, &mut NoContent).unwrap();
    let owner = w.player_by_name(name).unwrap().id;
    let actor = call(
        &mut w,
        2,
        "npcs.spawn",
        &[
            json!({"id":123,"x":20,"y":30,"level":0,"ownerPlayerId":owner,
        "sourceKey":"companion","follower":{"itemId":456}}),
        ],
    )
    .unwrap();
    let old = id(&actor);
    w.content.player(owner).instance_npcs.insert(old);
    let next = call(&mut w, 3, "npcs.replace", &[actor, json!(124)]).unwrap();
    let next = id(&next);
    assert_eq!(w.content.players[&owner].companion, Some(next));
    assert!(!w.content.players[&owner].instance_npcs.contains(&old));
    assert!(w.content.players[&owner].instance_npcs.contains(&next));
    assert_eq!(w.content.npcs[&next].companion, Some((owner, 456)));
    assert_eq!(w.content.npcs[&next].owner, Some(owner));
}

#[test]
fn adopting_static_actor_preserves_clock_and_refuses_conflicting_slots() {
    let mut w = world();
    let actor = call(
        &mut w,
        5,
        "npcs.spawn",
        &[json!({"id":123,"x":20,"y":30,"level":0})],
    )
    .unwrap();
    assert_eq!(
        call(
            &mut w,
            100,
            "npcs.claimSource",
            &[actor.clone(), json!("adopted")]
        )
        .unwrap(),
        json!(true)
    );
    assert_eq!(
        call(
            &mut w,
            101,
            "npcs.claimSource",
            &[actor.clone(), json!("adopted")]
        )
        .unwrap(),
        json!(true)
    );
    assert_eq!(
        call(&mut w, 101, "npc.createdTick", std::slice::from_ref(&actor)).unwrap(),
        json!(5)
    );
    assert_eq!(
        call(
            &mut w,
            101,
            "npcs.claimSource",
            &[actor.clone(), json!("other")]
        )
        .unwrap(),
        json!(false)
    );
    let other = spawn(&mut w, "occupied", -1, None);
    assert_eq!(
        call(&mut w, 101, "npcs.claimSource", &[other, json!("adopted")]).unwrap(),
        json!(false)
    );
    assert_eq!(
        call(
            &mut w,
            101,
            "npcs.findBySource",
            &[json!("adopted"), json!(-1)]
        )
        .unwrap(),
        actor
    );
}

#[test]
fn movement_policy_validates_pose_home_and_footprint_and_survives_replacement() {
    let mut w = world();
    let actor = spawn(&mut w, "flying", -1, None);
    let policy = json!({"ignoreFlags":2097408,"bounds":{"minX":10,"minY":20,"maxX":25,"maxY":35}});
    assert_eq!(
        call(
            &mut w,
            8,
            "npcs.setMovementPolicy",
            &[actor.clone(), policy.clone()]
        )
        .unwrap(),
        json!(true)
    );
    let original = w.content.npcs[&id(&actor)].movement_policy;
    for invalid in [
        json!({"ignoreFlags":-1}),
        json!({"bounds":{"minX":21,"minY":30,"maxX":25,"maxY":35}}),
    ] {
        assert_eq!(
            call(
                &mut w,
                8,
                "npcs.setMovementPolicy",
                &[actor.clone(), invalid]
            )
            .unwrap(),
            json!(false)
        );
        assert_eq!(w.content.npcs[&id(&actor)].movement_policy, original);
    }
    assert!(
        call(
            &mut w,
            8,
            "npcs.setMovementPolicy",
            &[actor.clone(), json!({"typo":1})]
        )
        .is_err()
    );
    assert_eq!(
        call(&mut w, 8, "npcs.setRoaming", &[actor.clone(), json!(100)]).unwrap(),
        json!(true)
    );
    assert_eq!(w.npcs[&id(&actor)].spawn.wander_radius, 100);
    assert_eq!(w.npc_world.npcs[&id(&actor)].wander_radius, 100);
    assert!(!w.npc_world.npcs[&id(&actor)].stationary);
    assert_eq!(
        call(&mut w, 8, "npcs.setRoaming", &[actor.clone(), json!(-1)]).unwrap(),
        json!(false)
    );
    let next = call(&mut w, 9, "npcs.replace", &[actor, json!(124)]).unwrap();
    assert_eq!(w.content.npcs[&id(&next)].movement_policy, original);
    assert_eq!(w.npcs[&id(&next)].spawn.wander_radius, 100);
    assert_eq!(
        call(&mut w, 10, "npcs.setRoaming", &[next.clone(), json!(0)]).unwrap(),
        json!(true)
    );
    assert!(w.npc_world.npcs[&id(&next)].stationary);
}

#[test]
fn scripted_idle_spawn_replace_and_checkpoint_keep_content_motion_authority() {
    let mut w = world();
    let actor=call(&mut w,0,"npcs.spawn",&[json!({"id":123,"sourceKey":"scripted","x":20,"y":30,"level":0,"wanderRadius":0,"idleMovement":"scripted"})]).unwrap();
    assert!(w.npc_world.npcs[&id(&actor)].scripted_idle);
    let count = w.npcs.len();
    assert!(call(
        &mut w,
        0,
        "npcs.spawn",
        &[json!({"id":123,"sourceKey":"invalid","x":20,"y":30,"level":0,"idleMovement":"typo"})]
    )
    .unwrap()
    .is_null());
    assert_eq!(w.npcs.len(), count);
    let replacement = call(&mut w, 1, "npcs.replace", &[actor, json!(124)]).unwrap();
    assert!(
        w.npc_world.npcs[&id(&replacement)].scripted_idle,
        "replacement retains idle authority"
    );
    let snapshot = w.snapshot(&std::collections::BTreeMap::new(), [0; 3]);
    w.restore(&snapshot).unwrap();
    assert!(
        w.npc_world.npcs[&id(&replacement)].scripted_idle,
        "checkpoint retains idle authority"
    );
}
