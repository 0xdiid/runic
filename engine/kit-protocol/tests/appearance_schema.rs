//! A non-OSRS appearance schema through the player sync encoder. The bytes are pinned in
//! `fixtures/appearance-schema.json` (UPDATE_SYNC=1 rewrites), which the client decodes with
//! the same schema in `apps/client/tests/appearance-schema.test.ts`.

use kit_protocol::players::{
    self, Appearance, AppearanceSchema, AppearanceSlot, HeadIcon, HeadIcons, LivePlayer,
    PlayerFrame, PlayerSyncSession, PlayerView,
};

/// Fourteen wire slots, the last two only kits, three body kits, two colours, three body
/// types and a prayer icon alone; no trailing ammo or weapon counts.
fn schema() -> AppearanceSchema {
    let mut slots: Vec<AppearanceSlot> = (0..12)
        .map(|e| AppearanceSlot {
            equip: Some(e),
            kit: None,
        })
        .collect();
    slots[1].kit = Some(0);
    slots.push(AppearanceSlot {
        equip: None,
        kit: Some(1),
    });
    slots.push(AppearanceSlot {
        equip: None,
        kit: Some(2),
    });
    AppearanceSchema {
        slots,
        genders: 3,
        kits: 3,
        colors: 2,
        head_icons: vec![HeadIcon::Prayer],
        ammo_slot: None,
        weapon_slot: None,
        slot_bases: None,
        recolors: None,
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn a_non_osrs_schema_round_trips_through_player_sync() {
    pin(schema(), [30, 40, 50], "appearance-schema.json");
}

/// Wider slot bases carry kit ids past 255: kits at 1024, items at 4096.
#[test]
fn slot_bases_carry_kit_ids_past_255() {
    let mut s = schema();
    s.slot_bases = Some(kit_protocol::wire::SlotBases {
        kit: 1024,
        item: 4096,
    });
    pin(s, [300, 2000, 50], "appearance-slot-bases.json");
}

#[test]
fn npc_body_retains_equipment_with_a_non_osrs_schema() {
    let mut s = schema();
    s.slot_bases = Some(kit_protocol::wire::SlotBases {
        kit: 1024,
        item: 4096,
    });
    pin_body(s, [300, 2000, 50], "player-npc-body.json", Some(0));
}

fn pin(schema: AppearanceSchema, kits: [i64; 3], file: &str) {
    pin_body(schema, kits, file, None);
}
fn pin_body(schema: AppearanceSchema, kits: [i64; 3], file: &str, npc: Option<i64>) {
    let mut equip = vec![-1; 12];
    equip[0] = 4151;
    equip[11] = 1038;
    let appearance = Appearance {
        gender: 2,
        colors: Some(vec![7, 12]),
        kits: Some(kits.to_vec()),
        equip: Some(equip),
        equip_qty: None,
        npc_type_id: npc,
        head_icons: Some(HeadIcons {
            prayer: Some(4),
            skull: Some(1),
        }),
    };
    let (x, y) = (3222 * 128 + 64, 3218 * 128 + 64);
    let live = LivePlayer {
        id: 1,
        x,
        y,
        combat_level: 3,
        skill_total: 32,
        ..LivePlayer::default()
    };
    let frame = PlayerFrame {
        tick: 1,
        tick_ms: 300,
        players: vec![live.clone()],
        views: vec![PlayerView {
            id: 1,
            x,
            y,
            appearance: Some(appearance),
            appearance_dirty: true,
            name: Some("pip".into()),
            ..PlayerView::default()
        }],
        appearance_schema: Some(schema.clone()),
        ..PlayerFrame::default()
    };
    let r = players::encode(&mut PlayerSyncSession::default(), &live, &frame, None);
    let json = serde_json::json!({
        "schema": schema,
        "id": 1,
        "baseX": r.base_tile_x,
        "baseY": r.base_tile_y,
        "packet": hex(&r.bytes),
    });
    let json = serde_json::to_string_pretty(&json).unwrap();
    let path = format!("{}/../fixtures/{file}", env!("CARGO_MANIFEST_DIR"));
    if std::env::var_os("UPDATE_SYNC").is_some() {
        std::fs::write(&path, json + "\n").unwrap();
    } else {
        let pinned = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            pinned.trim_end(),
            json,
            "rerun with UPDATE_SYNC=1 if intended"
        );
    }
}

/// Three steps in one tick (a faster world): a near teleport flagged walk, which the client
/// glides along (`apps/client/tests/appearance-schema.test.ts`). Pinned in
/// `fixtures/player-glide.json`.
#[test]
fn three_steps_glide_as_a_flagged_near_teleport() {
    use kit_protocol::players::Step;
    let at = |tx: i64| LivePlayer {
        id: 1,
        x: tx * 128 + 64,
        y: 3218 * 128 + 64,
        ..LivePlayer::default()
    };
    let view = |tx: i64| PlayerView {
        id: 1,
        x: tx * 128 + 64,
        y: 3218 * 128 + 64,
        name: Some("pip".into()),
        ..PlayerView::default()
    };
    let mut session = PlayerSyncSession::default();
    let first = PlayerFrame {
        tick: 1,
        players: vec![at(3222)],
        views: vec![view(3222)],
        ..PlayerFrame::default()
    };
    let a = players::encode(&mut session, &at(3222), &first, None);
    // East (4) three times, walking.
    let steps = (1..=3)
        .map(|i| Step {
            x: 3222 + i,
            y: 3218,
            level: 0,
            direction: Some(4),
            traversal: Some(1),
            running: false,
        })
        .collect();
    let second = PlayerFrame {
        tick: 2,
        players: vec![at(3225)],
        views: vec![view(3225)],
        steps: [(1, steps)].into(),
        ..PlayerFrame::default()
    };
    let b = players::encode(&mut session, &at(3225), &second, None);
    let json = serde_json::json!({
        "id": 1, "baseX": a.base_tile_x, "baseY": a.base_tile_y,
        "first": hex(&a.bytes), "second": hex(&b.bytes),
    });
    let json = serde_json::to_string_pretty(&json).unwrap();
    let path = format!(
        "{}/../fixtures/player-glide.json",
        env!("CARGO_MANIFEST_DIR")
    );
    if std::env::var_os("UPDATE_SYNC").is_some() {
        std::fs::write(&path, json + "\n").unwrap();
    } else {
        let pinned = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            pinned.trim_end(),
            json,
            "rerun with UPDATE_SYNC=1 if intended"
        );
    }
}
