//! A second game on the engine: games/hello (its own game.json, the `default`
//! ruleset, a 400 ms tick, its own appearance block and sync limits) boots on kit-server with
//! only a minigame of its own. A player logs in, runs three tiles a tick, waves through the pack's
//! custom intent, and the validator replays all of it with no mismatches.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use kit_content::Manifest;
use kit_protocol::codec::encode;
use kit_protocol::wire::{CustomValue, Downstream, Envelope, Intent, ServerMessage, Upstream};
use kit_server::boot::Genesis;
use kit_server::gate::Shared;
use kit_server::pack::Pack;
use kit_server::store::SqliteStore;
use kit_server::tick::Engine;
use kit_server::validate::Mismatch;
use kit_session::Minigame;
use kit_session::runner::Runner;
use kit_sim::{Store, WorldState, replay};
use tokio::sync::mpsc::unbounded_channel;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// `build-pack --game games/hello` into `out`.
fn build_hello(out: &Path) {
    let r = Command::new("node")
        .current_dir(root())
        .args(["--import", "tsx", "packages/kit/scripts/pack.ts"])
        .args(["--game", "games/hello", "--out"])
        .arg(out)
        .output()
        .expect("needs node to build the hello pack");
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
}

fn read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

/// The hello world on a fresh database in a new temporary directory.
fn hello_engine(name: &str) -> (Engine, PathBuf) {
    let dir = std::env::temp_dir().join(format!("kit-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    build_hello(&dir.join("pack"));
    let pack = dir.join("pack");
    let manifest = Manifest::parse(&read(&pack.join("pack.manifest.json"))).unwrap();
    assert_eq!(manifest.ruleset, "default");
    let data = read(&pack.join("pack-data.json"));
    let json: serde_json::Value = serde_json::from_str(&data).unwrap();
    let (rules, npcs) = replay::content_of(&json).unwrap();
    let files = (json["files"].as_object().unwrap().iter())
        .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
        .collect();
    // What the kit-server binary registers.
    let registry = hello_engine::registry();
    let ruleset = registry.choose(None, Some(&manifest)).unwrap();
    // ENG-69: collision from the game's own authored map square (50, 50), no OSRS squares.
    let cache = dir.join("cache");
    kit_cache_build::build::build_dir(&root().join("games/hello/cache"), &cache, None).unwrap();
    let collision =
        kit_server::collision::from_defs(&kit_cache::Definitions::open_dat2(&cache).unwrap());
    let walls = collision.flag_at(3200, 3218, 0).unwrap();
    assert_ne!(
        walls & kit_world::flag::FLOOR,
        0,
        "the authored border blocks"
    );
    assert_eq!(
        collision.flag_at(3222, 3218, 0),
        Some(0),
        "the spawn is open"
    );
    assert_eq!(collision.flag_at(3100, 3500, 0), None, "no OSRS squares");
    let db = dir.join("game.sqlite");
    let mut store = SqliteStore::open(&db).unwrap();
    let state = WorldState {
        world: "hello".into(),
        tick: 0,
        genesis_ms: 1_700_000_000_000,
        tick_ms: rules.tick_ms.unwrap(),
        secret: [3; 32],
    };
    assert_eq!(state.tick_ms, 400);
    store.put_world_state(&state).unwrap();
    let genesis = Genesis {
        state,
        gamemode: "hello".into(),
        ruleset,
        rules,
        npcs,
        collision,
        pack: Some(Pack {
            id: Pack::id_of(&manifest, &data),
            bundle: read(&pack.join("pack.js")),
            manifest,
            files,
            defs: None,
        }),
        content_files: Default::default(),
        registry: Arc::new(registry),
        // A new account: it starts at the game's own spawn tile.
        saves: Default::default(),
        names: Default::default(),
    };
    let shared = Arc::new(Shared::new(
        0,
        genesis.state.genesis_ms,
        genesis.state.tick_ms,
    ));
    let e = Engine::new(Arc::new(genesis), store, db, shared, 10).unwrap();
    (e, dir)
}

#[test]
fn hello_boots_plays_and_replays_on_kit_server() {
    let (mut e, dir) = hello_engine("hello");
    let pack = dir.join("pack");
    let db_path = dir.join("game.sqlite");

    let (conn, mut rx) = {
        let mut gate = e.shared.lock();
        let (tx, rx) = unbounded_channel();
        let conn = gate.open(tx);
        gate.conns.get_mut(&conn).unwrap().login =
            Some(("pip".into(), Instant::now() + Duration::from_secs(60)));
        assert!(gate.handshake(conn, encode(&Upstream::Handshake { client_type: 0 })));
        (conn, rx)
    };
    // The world messages (sounds, music) sent since the last call.
    let mut world = || {
        let mut out = Vec::new();
        while let Ok(m) = rx.try_recv() {
            if let kit_server::gate::Out::Frame(b) = m
                && let Ok(Downstream::Frame(f)) = kit_protocol::codec::decode::<Downstream>(&b)
            {
                out.extend(f.world);
            }
        }
        out
    };
    let mut seq = 0;
    let mut send = |e: &mut Engine, intent: Intent| {
        seq += 1;
        let tick = e.live.world.tick;
        let env = Envelope {
            target_tick: tick + 1,
            seq,
            intents: vec![intent],
        };
        e.shared
            .lock()
            .frame(conn, encode(&Upstream::Envelope(env)), tick + 1, tick);
    };
    let step = |e: &mut Engine, n: usize| (0..n).for_each(|_| e.step().unwrap());
    step(&mut e, 2);
    let id = e.live.world.player_by_name("pip").expect("in the world").id;
    assert_eq!(e.live.world.tick_ms, 400);
    let a = &e.live.world.players[&id].actor;
    assert_eq!((a.tile_x, a.tile_y), (3222, 3218), "rules.spawn");
    // ENG-74: the square's authored tune (cache/music/9000.mid) plays from login.
    assert!(
        (world().iter()).any(|m| matches!(m, ServerMessage::PlaySong { track_id: 9000, .. })),
        "the hello tune plays"
    );
    // ENG-72: the player stands and walks on hello's own seqs (cache/seq.json).
    let anim = &e.live.world.players[&id].anim;
    assert_eq!(
        (anim.idle, anim.walk, anim.run),
        (Some(30002), Some(30003), Some(30003))
    );

    // ENG-65: with no root, the login's modal is the top-level interface, as the client shows it.
    let content = &e.live.world.content;
    assert_eq!(content.roots.get(&id), Some(&900));
    let warns: Vec<_> = (content.logs.iter()).filter(|(l, _)| l != "info").collect();
    assert!(warns.is_empty(), "{warns:?}");

    // PRO-07: the signpost's input node submits text to the pack's handler.
    let sign = (900 << 16) | 2;
    send(
        &mut e,
        Intent::UiText {
            widget: sign,
            text: "Lumbridge".into(),
        },
    );
    step(&mut e, 1);
    let state = &e.live.world.content.players[&id].state;
    assert_eq!(
        state.get("destination"),
        Some(&serde_json::json!("Lumbridge"))
    );
    assert_eq!(e.live.world.content.roots.get(&id), None, "closed");

    // Run west: three tiles a tick in this game.
    let x = |e: &Engine| e.live.world.players[&id].actor.tile_x;
    let start = x(&e);
    send(
        &mut e,
        Intent::Move {
            x: start - 6,
            y: 3218,
            run: Some(true),
        },
    );
    step(&mut e, 1);
    assert_eq!(x(&e), start - 3);
    step(&mut e, 1);
    assert_eq!(x(&e), start - 6);

    // The pack's own binding: a custom intent that counts waves in player state.
    for times in [2, 3] {
        let fields = [("times".to_string(), CustomValue::Int(times))].into();
        send(
            &mut e,
            Intent::Custom {
                name: "wave".into(),
                fields,
            },
        );
        step(&mut e, 1);
    }
    let waves = e.live.world.content.players[&id]
        .state
        .get("waves")
        .cloned();
    assert_eq!(waves, Some(serde_json::json!(5)));
    // Each wave plays the authored chime (cache/sounds/20000.wav).
    let chimes = (world().iter())
        .filter(|m| {
            matches!(
                m,
                ServerMessage::Sound {
                    sound_id: 20000,
                    ..
                }
            )
        })
        .count();
    assert_eq!(chimes, 2);
    // Each wave also plays the authored spot animation 8000 (cache/spotanim.json).
    let content = &e.live.world.content;
    let warns: Vec<_> = (content.logs.iter()).filter(|(l, _)| l != "info").collect();
    assert!(warns.is_empty(), "{warns:?}");

    // DET-10: a new content epoch fires `player:reattach`, not a second `player:login`.
    let resumed = e.genesis.resume(&e.live.snapshot()).unwrap();
    let state = &resumed.world.content.players[&id].state;
    assert_eq!(state.get("logins"), Some(&serde_json::json!(1)));
    assert_eq!(state.get("reattaches"), Some(&serde_json::json!(1)));

    // A runner session (ENG-16): the pack opens it, the client plays from the seed and sends
    // its input log; the server replays the log and pays from the replayed score only.
    let props = |e: &Engine| e.live.world.content.players[&id].props.clone();
    let coins = |e: &Engine| {
        e.live.world.content.players[&id]
            .state
            .get("coins")
            .cloned()
    };
    let mut run = |e: &mut Engine, forged: u32| {
        let start = Intent::Custom {
            name: "run_start".into(),
            fields: Default::default(),
        };
        send(e, start);
        step(e, 1);
        let seed = props(e)["session.open"]["seed"].as_u64().unwrap() as u32;
        let mut g = Runner::new(seed);
        let log: Vec<u8> = (0..300)
            .map(|_| {
                let i = g.autopilot();
                g.step(i);
                Runner::encode(i)
            })
            .collect();
        let fields = [
            ("log".to_string(), CustomValue::Bytes(log)),
            (
                "score".to_string(),
                CustomValue::Int(i64::from(g.score() + forged)),
            ),
        ];
        send(
            e,
            Intent::Custom {
                name: "run_end".into(),
                fields: fields.into(),
            },
        );
        step(e, 1);
        assert!(!props(e).contains_key("session.open"), "closed");
        g.score()
    };
    run(&mut e, 5000);
    assert_eq!(coins(&e), None, "a forged score pays nothing");
    let score = run(&mut e, 0);
    assert_eq!(coins(&e), Some(serde_json::json!(score / 100)));
    // A live pack upgrade (ENG-45): the same bundle with another data file, queued as the
    // operator command does. The world keeps running on it, state and session intact.
    let pack2 = dir.join("pack2");
    std::fs::create_dir_all(&pack2).unwrap();
    std::fs::copy(pack.join("pack.js"), pack2.join("pack.js")).unwrap();
    let mut data2: serde_json::Value =
        serde_json::from_str(&read(&pack.join("pack-data.json"))).unwrap();
    data2["files"]["upgrade.txt"] = "v2".into();
    data2["rules"]["playerSync"] = serde_json::json!({ "maxPlayers": 5 });
    let data2 = serde_json::to_string(&data2).unwrap();
    let mut manifest2: serde_json::Value =
        serde_json::from_str(&read(&pack.join("pack.manifest.json"))).unwrap();
    manifest2["dataHash"] = kit_content::content_hash(&data2).into();
    std::fs::write(pack2.join("pack-data.json"), &data2).unwrap();
    std::fs::write(pack2.join("pack.manifest.json"), manifest2.to_string()).unwrap();
    step(&mut e, 2);
    let old = e.genesis.pack_id();
    let new =
        kit_server::console::upgrade(&db_path, "hello", "test", &pack2.join("pack.js")).unwrap();
    assert_ne!(old, new);
    step(&mut e, 1);
    assert_eq!(e.genesis.pack_id(), new);
    let files = &e.genesis.pack.as_ref().unwrap().files;
    assert_eq!(files.get("upgrade.txt").map(String::as_str), Some("v2"));
    let slots = e
        .shared
        .max_players
        .load(std::sync::atomic::Ordering::Relaxed);
    assert_eq!(
        slots, 4,
        "the gateway admits by the upgraded pack's player slots"
    );
    assert!(
        e.live.world.player_by_name("pip").is_some(),
        "still in the world"
    );
    let waves = e.live.world.content.players[&id]
        .state
        .get("waves")
        .cloned();
    assert_eq!(waves, Some(serde_json::json!(5)));
    send(
        &mut e,
        Intent::Custom {
            name: "wave".into(),
            fields: [("times".to_string(), CustomValue::Int(1))].into(),
        },
    );
    step(&mut e, 1);

    step(&mut e, 10);
    e.settle().unwrap();
    assert_eq!(e.mismatches, Vec::<Mismatch>::new());
    assert_eq!(e.validated, e.live.world.tick);
    let base = e.genesis.clone();
    e.shutdown().unwrap();
    // The journal replays across the upgrade, each epoch on its own pack.
    let mut store = SqliteStore::open(&db_path).unwrap();
    // The boot's pack, as kit-server's boot stores it.
    let boot = kit_server::pack::PackFiles::beside(&pack.join("pack.js"))
        .unwrap()
        .stored()
        .unwrap();
    assert_eq!(boot.id, old);
    store.put_pack(&boot).unwrap();
    let epochs = store.epochs("hello").unwrap();
    let reasons: Vec<&str> = epochs.iter().map(|e| e.reason.as_str()).collect();
    assert_eq!(reasons, ["boot", "upgrade"]);
    assert!(kit_server::audit::verify(&mut store, &base, 0).unwrap() > 0);
    #[cfg(feature = "chain")]
    posted_log_is_checked_by_replay(&mut store, &db_path, &base);
    let save = SqliteStore::open(&dir.join("game.sqlite"))
        .unwrap()
        .load_player("pip")
        .unwrap();
    assert_eq!(save.unwrap()["content"]["state"]["waves"], 6);
}

/// An account made since boot is not in the boot directory, but its save names it, so offline
/// operator actions reach it. Journaled and replayed by the validator, which persists them.
#[test]
fn offline_console_actions_reach_an_account_made_since_boot() {
    let (mut e, dir) = hello_engine("hello-new-account");
    let path = dir.join("game.sqlite");
    let queue = |words: &[&str]| {
        let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
        let action = kit_server::console::action(&words).unwrap();
        kit_server::console::queue(&path, "hello", "ops", &action).unwrap();
    };
    let step = |e: &mut Engine, n: usize| (0..n).for_each(|_| e.step().unwrap());
    let conn = {
        let mut gate = e.shared.lock();
        let (tx, rx) = unbounded_channel();
        std::mem::forget(rx); // frames are not read
        let conn = gate.open(tx);
        let c = gate.conns.get_mut(&conn).unwrap();
        c.login = Some(("Newbie".into(), Instant::now() + Duration::from_secs(60)));
        c.account = 7;
        assert!(gate.handshake(conn, encode(&Upstream::Handshake { client_type: 0 })));
        conn
    };
    step(&mut e, 3);
    assert_eq!(e.live.world.player_by_name("Newbie").unwrap().account, "#7");
    e.shared.lock().close(conn);
    step(&mut e, 3);
    assert!(e.live.world.player_by_name("Newbie").is_none(), "offline");

    let save = |e: &mut Engine| -> serde_json::Value {
        e.settle().unwrap();
        SqliteStore::open(&path)
            .unwrap()
            .load_player("#7")
            .unwrap()
            .expect("the account's save")
    };

    queue(&["ban", "Newbie"]);
    step(&mut e, 2);
    let props = save(&mut e)["content"]["props"].clone();
    assert!(props["operator.bannedUntil"].is_u64(), "{props}");

    queue(&["mute", "newbie"]);
    step(&mut e, 2);
    let props = save(&mut e)["content"]["props"].clone();
    assert!(
        props["operator.mutedUntil"].is_u64(),
        "any letter case: {props}"
    );
    queue(&["unmute", "Newbie"]);
    step(&mut e, 2);
    let props = save(&mut e)["content"]["props"].clone();
    assert!(props["operator.mutedUntil"].is_null(), "{props}");

    queue(&["restore", "Newbie", "995", "500"]);
    step(&mut e, 2);
    let bank = save(&mut e)["bank"].to_string();
    assert!(bank.contains("995"), "{bank}");

    // A rename moves the name: the old one stops working and the new one reaches the account.
    queue(&["rename", "Newbie", "Fresh"]);
    step(&mut e, 2);
    assert_eq!(save(&mut e)["name"], "Fresh");
    queue(&["restore", "Newbie", "1511", "3"]);
    queue(&["restore", "Fresh", "1513", "4"]);
    step(&mut e, 2);
    let bank = save(&mut e)["bank"].to_string();
    assert!(bank.contains("1513"), "the new name: {bank}");
    assert!(!bank.contains("1511"), "the old name: {bank}");

    e.settle().unwrap();
    assert_eq!(e.mismatches, Vec::<Mismatch>::new(), "the validator agrees");
    let base = e.genesis.clone();
    e.shutdown().unwrap();

    // The database alone replays all of it to the same roots.
    let mut store = SqliteStore::open(&path).unwrap();
    let boot = kit_server::pack::PackFiles::beside(&dir.join("pack/pack.js"))
        .unwrap()
        .stored()
        .unwrap();
    store.put_pack(&boot).unwrap();
    assert!(kit_server::audit::verify(&mut store, &base, 0).unwrap() > 0);
}

/// The log the poster would post for this world's checkpoints (an upgrade among them) passes, and
/// a wrong field fails, even with the database itself intact.
#[cfg(feature = "chain")]
fn posted_log_is_checked_by_replay(
    store: &mut SqliteStore,
    db: &Path,
    base: &kit_server::boot::Genesis,
) {
    use alloy::primitives::B256;
    use kit_server::anchor::{Anchor, check_epochs, journal_commitment, pack_hash};

    let rows = store.checkpoints("hello").unwrap();
    assert!(rows.len() >= 3, "{} checkpoints", rows.len());
    let posted: Vec<Anchor::Epoch> = rows
        .windows(2)
        .enumerate()
        .map(|(i, w)| {
            let (start, end) = (w[0].0 + 1, w[1].0);
            Anchor::Epoch {
                epoch: i as u64 + 1,
                startTick: start,
                endTick: end,
                prevRoot: B256::from_slice(&w[0].1),
                newRoot: B256::from_slice(&w[1].1),
                journalCommitment: journal_commitment(store, "hello", start, end).unwrap(),
                packHash: pack_hash(&store.pack_at("hello", end).unwrap().unwrap()),
                directoryHash: B256::ZERO,
            }
        })
        .collect();
    assert!(check_epochs(store, base, &posted).unwrap() > 0);

    let hashes: std::collections::BTreeSet<B256> = posted.iter().map(|e| e.packHash).collect();
    assert_eq!(hashes.len(), 2, "each pack is named across the upgrade");

    let check = |store: &mut SqliteStore, log: &[Anchor::Epoch], expected: &str| {
        let err = check_epochs(store, base, log).unwrap_err();
        assert!(err.contains(expected), "{expected}: {err}");
    };
    let bad = B256::repeat_byte(1);
    for at in 0..posted.len() {
        let mut log = posted.clone();
        log[at].newRoot = bad;
        // The next epoch no longer continues it, or its root is the replay's to refuse.
        let expected = if at + 1 < posted.len() {
            "does not continue"
        } else {
            "another root"
        };
        check(store, &log, expected);
        for later in log.iter_mut().skip(at + 1).take(1) {
            later.prevRoot = bad;
        }
        check(store, &log, "another root");

        let mut log = posted.clone();
        log[at].journalCommitment = bad;
        check(store, &log, "another journal");
        let mut log = posted.clone();
        log[at].packHash = bad;
        check(store, &log, "another pack");
        let mut log = posted.clone();
        log[at].epoch += 1;
        check(store, &log, "in the log");
    }
    let mut log = posted.clone();
    log[0].prevRoot = bad;
    check(store, &log, "starts from a root");
    let mut log = posted.clone();
    log[1].startTick += 1;
    check(store, &log, "does not continue");

    // The database's side: an edited snapshot, and a pack whose bytes are not what its id says.
    let conn = rusqlite::Connection::open(db).unwrap();
    let snapshot: Vec<u8> = conn
        .query_row("SELECT snapshot FROM epochs ORDER BY id LIMIT 1", [], |r| {
            r.get(0)
        })
        .unwrap();
    conn.execute(
        "UPDATE epochs SET snapshot = x'00' WHERE id = (SELECT MIN(id) FROM epochs)",
        [],
    )
    .unwrap();
    check(store, &posted, "another journal");
    conn.execute(
        "UPDATE epochs SET snapshot = ?1 WHERE id = (SELECT MIN(id) FROM epochs)",
        [&snapshot],
    )
    .unwrap();

    let (id, data): (String, Vec<u8>) = conn
        .query_row("SELECT id, data FROM packs LIMIT 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let mut text = String::new();
    std::io::Read::read_to_string(&mut flate2::read::ZlibDecoder::new(&data[..]), &mut text)
        .unwrap();
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::Write::write_all(&mut z, format!("{text} ").as_bytes()).unwrap();
    conn.execute(
        "UPDATE packs SET data = ?1 WHERE id = ?2",
        (z.finish().unwrap(), &id),
    )
    .unwrap();
    check(store, &posted, "do not match its id");
    conn.execute("UPDATE packs SET data = ?1 WHERE id = ?2", (&data, &id))
        .unwrap();
    assert!(check_epochs(store, base, &posted).is_ok(), "restored");
}

fn hello_cache() -> PathBuf {
    root().join("games/hello/cache")
}

/// Hello's appearance kits are its cache's idks, each drawn as the body part of its slot, and
/// its player animations are the sequences its cache builds.
#[test]
fn hello_rules_name_its_kits_and_animations() {
    let hello = hello_cache;
    let kits_src = kit_cache_build::build::Source::read(&hello()).unwrap();
    let rules: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(hello().join("../data/rules.json")).unwrap())
            .unwrap();
    let kits: Vec<u32> = serde_json::from_value(rules["appearance"]["kits"].clone()).unwrap();
    assert_eq!(kits_src.idks.iter().map(|k| k.id).collect::<Vec<_>>(), kits);
    // Kit slot i of the schema is body part i, the part the client draws it as.
    for (i, k) in kits_src.idks.iter().enumerate() {
        assert_eq!(k.body_part, Some(i as u8), "kit {}", k.id);
    }
    assert_eq!(
        (&rules["anim"]["idle"], &rules["anim"]["walk"]),
        (&30002.into(), &30003.into())
    );
}

/// Every id hello names (its cache source, data files, game.json and pack.ts) is an asset its
/// standalone cache ships, so it draws and plays with no base cache.
#[test]
fn hello_ships_every_asset_it_names() {
    use kit_cache::{Param, config_group};
    use kit_cache_build::build::{Source, Transform, build_dir};
    let hello = hello_cache;
    use std::collections::BTreeSet;
    let out = std::env::temp_dir().join(format!("kit-cache-own-{}", std::process::id()));
    build_dir(&hello(), &out, None).unwrap();
    let cache = kit_cache::Dat2Cache::open(&out.join("hello")).unwrap();
    let src = Source::read(&hello()).unwrap();
    let json = |p: &str| -> serde_json::Value {
        serde_json::from_str(&std::fs::read_to_string(hello().join(p)).unwrap()).unwrap()
    };
    let pack = std::fs::read_to_string(hello().join("../pack.ts")).unwrap();
    // Every number written after `key` in pack.ts.
    let after = |key: &str| -> Vec<u32> {
        pack.match_indices(key)
            .map(|(i, _)| {
                let rest = &pack[i + key.len()..];
                rest[..rest
                    .find(|c: char| !c.is_ascii_digit())
                    .unwrap_or(rest.len())]
                    .parse()
                    .unwrap()
            })
            .collect()
    };

    let set = || BTreeSet::<u32>::new();
    let (mut models, mut seqs, mut sprites, mut textures, mut fonts, mut scripts) =
        (set(), set(), set(), set(), set(), set());
    let (mut sounds, mut objs, mut npcs, mut varbits, mut underlays, mut overlays) =
        (set(), set(), set(), set(), set(), set());
    let transform = |t: &Option<Transform>, varbits: &mut BTreeSet<u32>| {
        if let Some(t) = t.as_ref().filter(|t| t.varbit >= 0) {
            varbits.insert(t.varbit as u32);
        }
    };
    for o in &src.objs {
        models.extend(
            o.model
                .iter()
                .chain(&o.male_models)
                .chain(&o.female_models)
                .map(|&m| u32::from(m)),
        );
        objs.extend(
            [o.cert_link, o.cert_template]
                .into_iter()
                .flatten()
                .map(u32::from),
        );
    }
    for n in &src.npcs {
        models.extend(
            n.models
                .iter()
                .chain(&n.chathead_models)
                .map(|&m| u32::from(m)),
        );
        seqs.extend(
            [n.idle_anim, n.walk_anim]
                .into_iter()
                .flatten()
                .map(u32::from),
        );
        transform(&n.transform, &mut varbits);
    }
    for l in &src.locs {
        models.extend(l.models.iter().map(|m| u32::from(m.model)));
        seqs.extend(l.anim.map(u32::from));
        transform(&l.transform, &mut varbits);
    }
    for k in &src.idks {
        models.extend(k.models.iter().map(|&m| u32::from(m)));
        models.extend(
            k.chathead_models
                .iter()
                .filter(|&&m| m >= 0)
                .map(|&m| m as u32),
        );
    }
    for s in &src.spotanims {
        models.insert(u32::from(s.model));
        seqs.extend(s.seq.map(u32::from));
    }
    sprites.extend(src.textures.iter().map(|t| u32::from(t.sprite)));
    for h in &src.health_bars {
        sprites.extend([h.front_sprite, h.back_sprite].into_iter().flatten());
    }
    for h in &src.hitsplats {
        let parts = [
            h.left_sprite,
            h.left_sprite2,
            h.middle_sprite,
            h.right_sprite,
        ];
        sprites.extend(parts.into_iter().flatten());
        fonts.extend(h.font);
    }
    textures.extend(src.overlays.iter().filter_map(|o| o.texture).map(u32::from));
    fn walk(c: &kit_cache_build::interface::Component, refs: &mut [&mut BTreeSet<u32>; 5]) {
        for (id, set) in [c.model, c.anim, c.sprite, c.font].into_iter().zip(0..) {
            if id >= 0 {
                refs[set].insert(id as u32);
            }
        }
        for args in c.listeners.values() {
            if let Some(Param::Int(script)) = args.first() {
                refs[4].insert(*script as u32);
            }
        }
        c.children.iter().for_each(|c| walk(c, refs));
    }
    {
        let mut refs = [
            &mut models,
            &mut seqs,
            &mut sprites,
            &mut fonts,
            &mut scripts,
        ];
        for (_, roots) in &src.interfaces {
            roots.iter().for_each(|c| walk(c, &mut refs));
        }
    }
    for m in &src.maps {
        for level in 0..4 {
            let Some(t) = m.terrain(level) else { continue };
            underlays.insert(u32::from(t.underlay));
            for tile in t.legend.values() {
                underlays.extend(tile.underlay.map(u32::from));
                overlays.extend(tile.overlay.map(u32::from));
            }
        }
    }
    // Model materials name their textures as `map_Kd <id>.png`.
    for entry in std::fs::read_dir(hello().join("models")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "mtl") {
            for line in std::fs::read_to_string(&path).unwrap().lines() {
                if let Some(file) = line.trim().strip_prefix("map_Kd ") {
                    textures.insert(file.trim().trim_end_matches(".png").parse().unwrap());
                }
            }
        }
    }
    for p in std::fs::read_dir(hello().join("patches")).unwrap() {
        let patch: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(p.unwrap().path()).unwrap()).unwrap();
        sounds.extend(
            patch["samples"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s["sound"].as_u64().unwrap() as u32),
        );
    }
    let rules = json("../data/rules.json");
    seqs.extend(
        rules["anim"]
            .as_object()
            .unwrap()
            .values()
            .map(|v| v.as_u64().unwrap() as u32),
    );
    objs.extend(
        json("../data/item-rules.json")
            .as_object()
            .unwrap()
            .keys()
            .map(|k| k.parse::<u32>().unwrap()),
    );
    npcs.extend(
        json("../data/npc-spawns.json")
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_u64().unwrap() as u32),
    );
    // Health bars npc-spawn-types.json names; the hitsplats the engine sends (rules.json
    // `combat.hitsplats`, 0 when unset) and the client's default (game.json `HITSPLAT_DEFAULT`).
    let health_bars: BTreeSet<u32> = json("../data/npc-spawn-types.json")
        .as_object()
        .unwrap()
        .values()
        .filter_map(|t| t["healthBarDef"].as_u64().map(|v| v as u32))
        .collect();
    let mut hitsplats: BTreeSet<u32> = match rules["combat"]["hitsplats"].as_object() {
        Some(h) => h.values().map(|v| v.as_u64().unwrap() as u32).collect(),
        None => [0].into(),
    };
    let game = json("../game.json");
    for (name, v) in game["client"]["ids"].as_object().unwrap() {
        let v = v.as_u64().unwrap() as u32;
        match name.as_str() {
            "HITSPLAT_DEFAULT" => hitsplats.insert(v),
            n if n.starts_with("HITSPLAT_SPRITE_") => sprites.insert(v),
            n if n.starts_with("FONT_") => fonts.insert(v),
            n => panic!("check what game.json client.ids {n} names"),
        };
    }
    assert!(!health_bars.is_empty());
    fonts.extend(after("font: "));
    objs.extend(after("itemId: "));
    sounds.extend(after("WAVE_SOUND = "));
    let spots: Vec<u32> = after("WAVE_SPOT = ");
    let tracks: Vec<u32> = after("HELLO_TRACK = ");
    assert!(!spots.is_empty() && !tracks.is_empty() && !sounds.is_empty());

    let archives = |index| {
        cache
            .index(index)
            .unwrap()
            .keys()
            .copied()
            .collect::<BTreeSet<u32>>()
    };
    let configs = |group| {
        cache
            .configs(group)
            .unwrap()
            .keys()
            .copied()
            .collect::<BTreeSet<u32>>()
    };
    let seq_defs: BTreeSet<u32> = configs(config_group::SEQ);
    let anims: BTreeSet<u32> = src
        .seqs
        .iter()
        .filter(|s| seqs.contains(&s.id))
        .map(|s| u32::from(s.anim))
        .collect();
    let missing = |what: &str, want: &BTreeSet<u32>, have: &BTreeSet<u32>| {
        let gone: Vec<_> = want.difference(have).collect();
        assert!(
            gone.is_empty(),
            "hello names {what} it does not ship: {gone:?}"
        );
    };
    missing("models", &models, &archives(7));
    missing("seqs", &seqs, &seq_defs);
    missing("frame groups", &anims, &archives(0));
    missing("framemaps", &anims, &archives(1));
    missing("sprites", &sprites, &archives(8));
    missing(
        "textures",
        &textures,
        &cache.index(9).unwrap()[&0].keys().copied().collect(),
    );
    missing("fonts", &fonts, &archives(13));
    missing("scripts", &scripts, &archives(12));
    missing("sounds", &sounds, &archives(4));
    missing("tracks", &tracks.into_iter().collect(), &archives(6));
    missing(
        "spotanims",
        &spots.into_iter().collect(),
        &configs(config_group::SPOTANIM),
    );
    missing("objs", &objs, &configs(config_group::OBJ));
    missing(
        "health bars",
        &health_bars,
        &configs(config_group::HEALTHBAR),
    );
    missing("hitsplats", &hitsplats, &configs(config_group::HITSPLAT));
    missing("npcs", &npcs, &configs(config_group::NPC));
    missing("varbits", &varbits, &configs(config_group::VARBIT));
    // Floors are stored as id + 1; 0 is none.
    let floor = |s: &BTreeSet<u32>| {
        s.iter()
            .filter(|&&f| f > 0)
            .map(|f| f - 1)
            .collect::<BTreeSet<_>>()
    };
    missing("underlays", &floor(&underlays), &configs(1));
    missing(
        "overlays",
        &floor(&overlays),
        &configs(config_group::OVERLAY),
    );
    for name in game["client"]["login"]["titleSprites"]
        .as_object()
        .unwrap()
        .values()
    {
        assert!(
            cache
                .archive_named(8, name.as_str().unwrap())
                .unwrap()
                .is_some(),
            "sprite {name}"
        );
    }
    std::fs::remove_dir_all(&out).unwrap();
}
