//! Wire samples: every message shape the engine sends or reads, encoded, with its serde JSON.
//! `fixtures/wire.json` pins the bytes; the client's generated codec decodes the same file
//! back to the same JSON (`apps/client/tests/wire-codec.test.ts`). `UPDATE_WIRE=1` rewrites it.

use std::collections::BTreeMap;

use kit_protocol::codec::{decode, encode};
use kit_protocol::wire::*;
use serde_json::{Value, json};

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

fn frame() -> Frame {
    let script = Script {
        script_id: 2153,
        args: vec![ScriptArg::Int(-1), ScriptArg::Str("Bank".into())],
    };
    Frame {
        tick: 70_000,
        // Past 2^32 ms since the epoch: the 32-bit v1 field wrapped here.
        time: 1_700_000_000_000 + 70_000 * 600,
        actors: Some(Actors {
            base_x: 3168,
            base_y: 3168,
            local_index: 7,
            players: vec![0x80, 0x12, 0xff],
            npcs: vec![],
            npcs_large: false,
        }),
        vars: vec![
            ServerMessage::Varp {
                varp_id: 173,
                value: 1,
            },
            ServerMessage::Varbit {
                varbit_id: 4070,
                value: -5,
            },
        ],
        ui: vec![
            ServerMessage::Widget(Widget::OpenSub {
                target_uid: (161 << 16) | 16,
                group_id: 12,
                kind: 0,
                varps: BTreeMap::from([(281, 1000)]),
                varbits: BTreeMap::new(),
                hidden_uids: vec![786_445],
                pre_scripts: vec![script.clone()],
                post_scripts: vec![],
            }),
            ServerMessage::Widget(Widget::DialogAbort),
            ServerMessage::Widget(Widget::SetText {
                uid: 15_138_820,
                text: "Click here to continue".into(),
            }),
            ServerMessage::RunClientScript {
                script_id: script.script_id,
                args: script.args,
            },
        ],
        inventories: vec![SlotDelta {
            container: kit_protocol::BANK,
            capacity: 800,
            reset: false,
            slots: vec![SlotItem {
                slot: 3,
                item_id: 995,
                quantity: 2_147_483_647,
                placeholder: false,
                tab: Some(2),
            }],
        }],
        world: vec![
            ServerMessage::LocAnim {
                loc_id: 100,
                tile: Tile { x: 3224, y: 3220 },
                level: 0,
                shape: 10,
                rotation: 1,
                anim_id: 123,
                world_view_id: Some(-1),
                persistent: true,
                source_key: None,
                clock: None,
            },
            ServerMessage::LocAnim {
                loc_id: 100,
                tile: Tile { x: 3224, y: 3220 },
                level: 0,
                shape: 10,
                rotation: 1,
                anim_id: 456,
                world_view_id: Some(-1),
                persistent: true,
                source_key: Some("garden,樹:one".into()),
                clock: Some(LocAnimationClock {
                    request_id: "play:18446744073709551615".into(),
                    started_tick: 42,
                    elapsed_ms: 1800,
                }),
            },
            ServerMessage::Spot {
                spot_id: 624,
                tile: LevelTile {
                    x: 3243,
                    y: 3207,
                    level: 0,
                },
                height: None,
                delay: Some(0),
            },
            ServerMessage::ZoneReset {
                zone_x: 402,
                zone_y: 402,
                level: 0,
            },
            ServerMessage::PlayerOp {
                index: 1,
                text: Some("Attack".into()),
                priority: false,
            },
            ServerMessage::Prompt {
                id: 3,
                kind: kit_protocol::wire::ResumeKind::Count,
            },
            ServerMessage::CustomWidgets {
                groups: vec![kit_protocol::wire::CustomWidgetGroup {
                    group_id: 900,
                    nodes: vec![kit_protocol::wire::CustomWidgetNode::Input {
                        id: 2,
                        parent: None,
                        x: Some(4),
                        y: Some(4),
                        width: Some(120),
                        h: Some(20),
                        x_mode: None,
                        y_mode: None,
                        w_mode: None,
                        h_mode: None,
                        hidden: None,
                        ops: None,
                        font: 495,
                        color: 0xff_ff_ff,
                        text: None,
                        placeholder: Some("Where to?".into()),
                        max_length: Some(30),
                        shadow: Some(true),
                    }],
                }],
            },
            ServerMessage::LocChange {
                old_id: 1276,
                new_id: 1342,
                tile: Tile { x: 3222, y: 3219 },
                level: 0,
                old_rotation: None,
                new_rotation: Some(2),
                new_tile: None,
                new_shape: None,
                source_key: None,
            },
            ServerMessage::LocChange {
                old_id: 0,
                new_id: 1342,
                tile: Tile { x: 3222, y: 3219 },
                level: 0,
                old_rotation: None,
                new_rotation: Some(2),
                new_tile: None,
                new_shape: Some(22),
                source_key: Some("spawn:one".into()),
            },
            ServerMessage::GroundItems(GroundItems::Delta {
                serial: 9,
                upserts: vec![GroundStack {
                    id: 1,
                    item_id: 526,
                    quantity: 1,
                    tile: LevelTile {
                        x: 3222,
                        y: 3218,
                        level: 0,
                    },
                    created_tick: Some(69_990),
                    private_until_tick: None,
                    expires_tick: Some(70_200),
                    owner_id: Some(7),
                    is_private: true,
                    ownership: None,
                }],
                removes: vec![4],
            }),
            ServerMessage::Camera(Camera::Reset),
            ServerMessage::Camera(Camera::Move {
                x: 3200,
                y: 3200,
                height: 400,
                instant: true,
            }),
        ],
        chat: vec![ServerMessage::Chat {
            message_type: "game".into(),
            text: "You get some logs.".into(),
            from: None,
            prefix: None,
            player_id: None,
            chat_type: None,
            player_type: None,
        }],
        events: vec![
            ServerMessage::Handshake {
                id: 7,
                name: Some("Smoke".into()),
                appearance: Some(HandshakeAppearance {
                    gender: Some(0),
                    colors: Some(vec![0, 3, 2, 0, 0]),
                    kits: Some(vec![0, 10, 18, 26, 33, 36, 42]),
                    equip: None,
                }),
                chat_icons: None,
                chat_prefix: None,
                world: 301,
            },
            ServerMessage::Combat(CombatState {
                weapon_category: 0,
                active_prayers: vec!["thick_skin".into(), "burst_of_strength".into()],
                special_energy: Some(100),
                ..CombatState::default()
            }),
            ServerMessage::Skills(Skills::Delta {
                skills: vec![Skill {
                    id: 8,
                    xp: 25,
                    base_level: 1,
                    virtual_level: 1,
                    boost: -1,
                    current_level: 1,
                }],
                total_level: 33,
                combat_level: 3,
            }),
            ServerMessage::Anim(AnimSet {
                idle: Some(808),
                walk: Some(819),
                ..AnimSet::default()
            }),
            ServerMessage::Custom {
                name: "shop".into(),
                fields: [
                    ("kind".to_string(), CustomData::Str("open".into())),
                    (
                        "shopId".to_string(),
                        CustomData::Str("lumbridge_general".into()),
                    ),
                    ("generalStore".to_string(), CustomData::Bool(true)),
                    (
                        "stock".to_string(),
                        CustomData::List(vec![CustomData::Record(
                            [
                                ("slot".to_string(), CustomData::Int(0)),
                                ("itemId".to_string(), CustomData::Int(1931)),
                                ("quantity".to_string(), CustomData::Int(30)),
                                ("priceEach".to_string(), CustomData::Int(-1)),
                            ]
                            .into(),
                        )]),
                    ),
                ]
                .into(),
            },
            ServerMessage::LogoutResponse {
                success: false,
                reason: Some("You can't log out right now.".into()),
            },
            ServerMessage::FriendsChat {
                channel: Some(FriendsChannel {
                    name: "Zezima".into(),
                    owner: "Zezima".into(),
                    min_kick_rank: 2,
                    local_rank: -1,
                    members: vec![FriendsChatMember {
                        name: "Smoke".into(),
                        world: 1,
                        rank: -1,
                    }],
                }),
                friends: vec![FriendEntry {
                    name: "Bob".into(),
                    previous_name: String::new(),
                    world: 1,
                    rank: 0,
                    is_online: true,
                }],
                ignores: vec![IgnoreEntry {
                    name: "Carol".into(),
                    previous_name: String::new(),
                }],
            },
        ],
        receipts: vec![
            Receipt {
                seq: 1,
                accepted: true,
                reason: None,
            },
            Receipt {
                seq: 1,
                accepted: false,
                reason: Some("stale seq, last ran 1".into()),
            },
        ],
    }
}

fn intents() -> Vec<Intent> {
    vec![
        Intent::Move {
            x: 3226,
            y: 3218,
            run: Some(false),
        },
        Intent::Op {
            target: Target::Npc { id: 19963 },
            op: 1,
            run: None,
        },
        Intent::Op {
            target: Target::Loc {
                id: 1276,
                x: 3222,
                y: 3219,
                source_key: None,
            },
            op: 1,
            run: Some(true),
        },
        Intent::Op {
            target: Target::Loc {
                id: 1276,
                x: 3222,
                y: 3219,
                source_key: Some("garden:樹".into()),
            },
            op: 1,
            run: None,
        },
        Intent::Op {
            target: Target::Slot {
                widget: 149 << 16,
                slot: 0,
                item: 1511,
            },
            op: 5,
            run: None,
        },
        Intent::Use {
            slot: 2,
            item: 590,
            on: Target::Obj {
                id: 1511,
                x: 3222,
                y: 3218,
            },
        },
        Intent::Ui {
            widget: (160 << 16) | 29,
            op: 1,
            sub_op: None,
            slot: Some(-1),
            item: None,
        },
        Intent::Close,
        Intent::Resume {
            prompt: 0,
            value: ResumeValue::Pause {
                widget: (231 << 16) | 5,
                child: -1,
            },
        },
        Intent::Resume {
            prompt: 3,
            value: ResumeValue::Count(28),
        },
        Intent::Resume {
            prompt: 0,
            value: ResumeValue::Text("hello".into()),
        },
        Intent::Pref {
            varp: 173,
            value: 1,
        },
        Intent::Chat {
            channel: Channel::Public,
            text: "::item 995 1000".into(),
            colour: 0,
            effects: 0,
            pattern: None,
        },
        Intent::Appearance {
            gender: 1,
            kits: vec![-1, 10, 18, 26, 33, 36, 42],
            colors: vec![0, 3, 2, 0, 0],
        },
        Intent::Logout,
        Intent::Drag {
            widget: (12 << 16) | 12,
            from_slot: 3,
            to_widget: (12 << 16) | 10,
            to_slot: 65535,
        },
        Intent::Custom {
            name: "item_spawner_search".into(),
            fields: [
                ("query".to_string(), CustomValue::Str("rune".into())),
                ("page".to_string(), CustomValue::Int(-2)),
                ("exact".to_string(), CustomValue::Bool(true)),
            ]
            .into(),
        },
        Intent::Chat {
            channel: Channel::Friends,
            text: "hi".into(),
            colour: 14,
            effects: 2,
            pattern: Some(vec![1, 2]),
        },
        Intent::FriendsChat {
            action: FriendsChatAction::Join,
            name: Some("Zezima".into()),
        },
        Intent::FriendsChat {
            action: FriendsChatAction::Leave,
            name: None,
        },
        Intent::Face { x: 3222, y: 3218 },
        Intent::Teleport {
            x: 3222,
            y: 3218,
            level: 0,
        },
        Intent::Friend {
            action: FriendAction::Rank,
            name: "Bob".into(),
            rank: Some(3),
        },
        Intent::Ignore {
            action: IgnoreAction::Add,
            name: "Carol".into(),
        },
        Intent::PrivateMessage {
            to: "Bob".into(),
            text: "psst".into(),
        },
        Intent::PhraseChat {
            channel: Channel::Public,
            phrase: 7,
            args: vec![99, -1],
        },
        Intent::Operator {
            action: OperatorAction::Mute {
                target: "Bob".into(),
                ticks: 6000,
            },
        },
        Intent::Operator {
            action: OperatorAction::TeleportTo {
                target: "Bob".into(),
            },
        },
        Intent::UiText {
            widget: (900 << 16) | 2,
            text: "Lumbridge".into(),
        },
    ]
}

/// A world entity's scene, its spawn and a glide with a mask.
fn boat() -> Frame {
    let pose = WorldEntityPose {
        x: 390_912,
        y: 0,
        z: 408_704,
        orientation: 0,
    };
    // A full 4 x 13 x 13 template with the boat's chunk in the centre.
    let mut template = vec![vec![vec![-1; 13]; 13]; 4];
    template[1][6][6] = (1 << 24) | (480 << 14) | (800 << 3);
    Frame {
        tick: 3,
        world: vec![
            ServerMessage::RebuildWorldentity {
                entity_index: 3426,
                config_id: 2,
                size_x: 8,
                size_z: 8,
                zone_x: 480,
                zone_z: 800,
                region_x: 480,
                region_y: 800,
                force_reload: false,
                template_chunks: template,
                xtea_keys: vec![vec![0, 0, 0, 0]],
                build_areas: vec![WorldEntityBuildArea {
                    source_base_x: 3840,
                    source_base_y: 6400,
                    dest_base_x: 15680,
                    dest_base_y: 6976,
                    planes: 4,
                    rotation: 0,
                }],
                extra_locs: vec![WorldEntityLoc {
                    source_key: Some("deck:🍄,one".into()),
                    id: 59620,
                    x: 3844,
                    y: 6406,
                    level: 1,
                    shape: 10,
                    rotation: 0,
                }],
                template_loc_changes: vec![
                    WorldLocChange {
                        old_id: 100,
                        new_id: 0,
                        x: 3054,
                        y: 3193,
                        level: -1,
                        new_rotation: None,
                        move_to_x: None,
                        move_to_y: None,
                        match_type: Some(10),
                        match_rotation: Some(2),
                        source_key: None,
                    },
                    WorldLocChange {
                        old_id: 0,
                        new_id: 59620,
                        x: 3055,
                        y: 3193,
                        level: -1,
                        new_rotation: Some(1),
                        move_to_x: None,
                        move_to_y: None,
                        match_type: Some(10),
                        match_rotation: None,
                        source_key: Some("legacy:🍄,kiln".into()),
                    },
                ],
                extra_npcs: vec![WorldEntityNpc {
                    id: 14958,
                    x: 3054,
                    y: 3192,
                    level: 0,
                }],
                world_x: 3054,
                world_y: 3193,
                base_plane: 1,
                board: true,
            },
            ServerMessage::WorldentityInfo {
                old_count: 0,
                old_updates: vec![],
                new_spawns: vec![WorldEntitySpawn {
                    entity_index: 3426,
                    size_x: 8,
                    size_z: 8,
                    config_id: 2,
                    draw_mode: 1,
                    position: pose,
                    mask: None,
                }],
            },
            ServerMessage::WorldentityInfo {
                old_count: 1,
                old_updates: vec![WorldEntityUpdate {
                    update_type: 2,
                    position_delta: Some(WorldEntityPose {
                        x: 0,
                        y: 0,
                        z: -192,
                        orientation: -128,
                    }),
                    mask: Some(WorldEntityMask {
                        animation_id: Some(1),
                        sequence_frame: None,
                        action_mask: Some(3),
                    }),
                }],
                new_spawns: vec![],
            },
        ],
        ..Frame::default()
    }
}

fn samples() -> Vec<Value> {
    let mut out = Vec::new();
    let mut add = |kind: &str, bytes: Vec<u8>, json: Value| {
        out.push(json!({ "type": kind, "hex": hex(&bytes), "json": json }));
    };
    let down = [
        Downstream::Welcome {
            tick_ms: 600,
            server_time: 1_742_000_000_000,
        },
        Downstream::LoginResponse {
            success: true,
            error_code: None,
            error: None,
            display_name: Some("Smoke".into()),
            session_token: Some("abc".into()),
            characters: vec![
                CharacterChoice {
                    token_id: 7,
                    name: Some("Pip".into()),
                },
                CharacterChoice {
                    token_id: 9,
                    name: None,
                },
            ],
        },
        Downstream::Frame(frame()),
        Downstream::Frame(Frame::default()),
        Downstream::Frame(boat()),
    ];
    for d in down {
        assert_eq!(decode::<Downstream>(&encode(&d)).as_ref(), Ok(&d));
        add("Downstream", encode(&d), serde_json::to_value(&d).unwrap());
    }
    let up = [
        Upstream::Hello {
            client: "osrs-typescript".into(),
            version: None,
        },
        Upstream::Login {
            username: "Smoke".into(),
            identity_token: "eyJ.test.token".into(),
            revision: 237,
            session_token: None,
            guest_key: None,
            character: None,
            password: None,
            create: false,
        },
        Upstream::Login {
            username: "Smoke".into(),
            identity_token: String::new(),
            revision: 237,
            session_token: None,
            guest_key: None,
            character: None,
            password: Some("correct horse".into()),
            create: true,
        },
        Upstream::Login {
            username: String::new(),
            identity_token: String::new(),
            revision: 237,
            session_token: Some("resume".into()),
            guest_key: Some("k".repeat(43)),
            character: Some(7),
            password: None,
            create: false,
        },
        Upstream::Handshake { client_type: 1 },
        Upstream::Envelope(Envelope {
            target_tick: 70_001,
            seq: 42,
            intents: intents(),
        }),
    ];
    for u in up {
        assert_eq!(decode::<Upstream>(&encode(&u)).as_ref(), Ok(&u));
        add("Upstream", encode(&u), serde_json::to_value(&u).unwrap());
    }
    out
}

#[test]
fn samples_match_the_pinned_bytes() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/wire.json");
    let got = Value::Array(samples());
    if std::env::var_os("UPDATE_WIRE").is_some() {
        std::fs::write(path, serde_json::to_string_pretty(&got).unwrap() + "\n").unwrap();
    }
    let want: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(
        got, want,
        "wire bytes changed; rerun with UPDATE_WIRE=1 if intended"
    );
}

#[test]
fn the_typescript_codec_is_current() {
    let generated = include_str!(concat!(env!("OUT_DIR"), "/wire.ts"));
    let checked_in = include_str!("../../../packages/protocol/wire.ts");
    assert_eq!(
        generated, checked_in,
        "packages/protocol/wire.ts is stale: cargo build -p kit-protocol"
    );
}

#[test]
fn hostile_input_is_rejected() {
    let ok = encode(&Upstream::Handshake { client_type: 0 });
    assert!(
        decode::<Upstream>(&ok[..ok.len() - 1]).is_err(),
        "truncated"
    );
    let mut long = ok.clone();
    long.push(0);
    assert!(decode::<Upstream>(&long).is_err(), "trailing bytes");
    assert!(decode::<Upstream>(&[99]).is_err(), "unknown variant");
}

#[test]
fn unnamed_entity_locations_keep_legacy_snapshot_and_root_encoding() {
    let value = serde_json::json!({"id":12,"x":1,"y":2,"level":0,"shape":10,"rotation":1});
    let loc: WorldEntityLoc = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(loc.source_key, None);
    assert_eq!(serde_json::to_value(&loc).unwrap(), value);
    assert_eq!(
        format!("{loc:?}"),
        "WorldEntityLoc { id: 12, x: 1, y: 2, level: 0, shape: 10, rotation: 1 }"
    );
    let named = WorldEntityLoc {
        source_key: Some("deck".into()),
        ..loc
    };
    assert!(format!("{named:?}").contains("source_key: \"deck\""));
}
