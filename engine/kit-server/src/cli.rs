//! The server's command line, shared by every server binary: `kit-server` (the engine's
//! `default` ruleset) and the binaries games assemble with their own [`Registry`].
//!
//! kit-server --gamemode <id> [--port 43594] [--host 0.0.0.0] [--world 301] [--db <game.sqlite>]
//!            [--ruleset name] [--sign-in password,wallet]
//!            [--pack-data <pack-data.json> | --content <fixture.json>]
//!            [--collision <dir> | --cache <caches root>] [--revision <n>] [--pack <pack.js>]
//! kit-server operator --gamemode <id> [--db path] [--as name] <mute|unmute|kick|ban> <account> [ticks]
//! kit-server operator ... restore <account> <item> <quantity> | rollback <account> <tick> | erase <account> | rename <account> <new name>
//! kit-server operator ... upgrade <pack.js> | announce <text>, a game message to everyone in the world
//! kit-server operator ... loc <x> <y> <level> <old id> <old shape> <old rotation> <new id> <new shape> <new rotation>
//! kit-server operator ... loc clear <x> <y> <level> <old id> <old shape>
//! kit-server operator ... actions <json array of operator actions> | rank <account> <rank>
//! kit-server operator ... clear-characters
//! kit-server verify-anchor [the server's own flags]
//! kit-server replay [--ruleset name] (--json <fixture.json> | --db <game.sqlite> --world <id> --content <content.json>) --collision <dir>
//!
//! `operator` queues an off-world operator action in the world's database; the running world
//! journals and runs it on its next tick (see `console.rs`). `upgrade` stores a built pack and
//! the running world switches to it at its next tick as a new content epoch, without a restart.
//!
//! The server prints one JSON line on stdout per event a tool may wait for: `listening` (with
//! `addr`), `upgraded` (`pack`, `by`, `tick`) and `upgrade_refused` (`pack`, `by`, `error`).
//!
//! `verify-anchor` replays this database's journal from its named packs and checks every epoch on
//! the Anchor contract against it (docs/CONTRACTS.md). It takes the flags the server ran with.
//!
//! Content data comes from the pack's `pack-data.json` (default: beside the pack), verified
//! against the manifest's `dataHash`; `--content` without `--pack` runs a sim fixture's content.
//! The ruleset is the manifest's `ruleset` unless `--ruleset` names one; gamemode ids are free.
//! The sign-in methods are the manifest's `signIn` unless `--sign-in` lists them, and a password
//! when neither does (docs/SIGN-IN.md).
//!
//! Ranks come from `accounts.permission_level`; `ADMIN_USERNAMES`, `MODERATOR_USERNAMES` and
//! `DEVELOPER_USERNAMES` (comma-separated account names) override it, e.g. for a local admin.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use kit_core::hex;
use kit_protocol::wire::OperatorAction;
use kit_sim::{NoContent, Store, WorldState, replay};
use sha2::{Digest, Sha256};

use crate::boot::Genesis;
use crate::gate::Shared;
use crate::pack::{Content, PackFiles};
use crate::registry::Registry;
use crate::store::SqliteStore;
use crate::tick::Engine;
use crate::{auth, collision, console, net};

/// Ticks between validated checkpoints (one minute).
const CHECKPOINT_EVERY: u64 = 100;

const USAGE: &str = "usage: kit-server --gamemode id [--port n] [--host addr] [--ruleset name] [--sign-in password,wallet] [--world n] [--db path] \
[--pack-data json | --content json] [--collision dir | --cache dir] [--revision n] [--pack js]";

struct Config {
    host: String,
    port: u16,
    gamemode: String,
    /// Overrides the pack manifest's ruleset.
    ruleset: Option<String>,
    /// Overrides the pack manifest's sign-in methods (`--sign-in password,wallet`).
    sign_in: Option<String>,
    /// The world number the client shows and friends lists name.
    world: i64,
    db: PathBuf,
    /// A sim fixture to load content data from instead of the pack data.
    content: Option<PathBuf>,
    /// The pack's content data, checked against its manifest's `dataHash`.
    pack_data: PathBuf,
    collision: Option<PathBuf>,
    cache: Option<PathBuf>,
    revision: i64,
    /// The content pack bundle; its manifest sits beside it as `<name>.manifest.json`.
    pack: Option<PathBuf>,
    registry: Arc<Registry>,
}

/// Find Runic from a nested working directory.
fn workspace_root() -> PathBuf {
    workspace_root_from(&std::env::current_dir().unwrap_or_default())
}

fn workspace_root_from(start: &std::path::Path) -> PathBuf {
    for dir in start.ancestors() {
        let manifest = std::fs::read_to_string(dir.join("package.json")).unwrap_or_default();
        if let Ok(manifest) = serde_json::from_str::<serde_json::Value>(&manifest)
            && manifest["name"] == "runic"
            && dir.join("Cargo.toml").is_file()
        {
            return dir.to_path_buf();
        }
    }
    start.to_path_buf()
}

fn config(mut args: impl Iterator<Item = String>, registry: Registry) -> Result<Config, String> {
    let root = workspace_root();
    let mut c = Config {
        host: "0.0.0.0".into(),
        port: 43594,
        gamemode: String::new(),
        ruleset: None,
        sign_in: None,
        world: kit_sim::DEFAULT_WORLD,
        db: PathBuf::new(),
        content: None,
        pack_data: PathBuf::new(),
        collision: None,
        cache: None,
        revision: 0,
        pack: None,
        registry: Arc::new(registry),
    };
    let mut db = None;
    let mut pack_data = None;
    while let Some(flag) = args.next() {
        let value = args.next().ok_or(USAGE)?;
        match flag.as_str() {
            "--host" => c.host = value,
            "--port" => c.port = value.parse().map_err(|_| USAGE)?,
            "--gamemode" => c.gamemode = value,
            "--ruleset" => c.ruleset = Some(value),
            "--sign-in" => c.sign_in = Some(value),
            "--world" => {
                c.world = value
                    .parse()
                    .ok()
                    .filter(|w| (1..=65535).contains(w))
                    .ok_or(USAGE)?
            }
            "--db" => db = Some(PathBuf::from(value)),
            "--content" => c.content = Some(PathBuf::from(value)),
            "--pack-data" => pack_data = Some(PathBuf::from(value)),
            "--collision" => c.collision = Some(PathBuf::from(value)),
            "--cache" => c.cache = Some(PathBuf::from(value)),
            "--revision" => c.revision = value.parse().map_err(|_| USAGE)?,
            "--pack" => c.pack = Some(PathBuf::from(value)),
            _ => return Err(USAGE.into()),
        }
    }
    c.pack_data = pack_data.unwrap_or_else(|| match &c.pack {
        Some(pack) => pack.with_file_name("pack-data.json"),
        None => PathBuf::new(),
    });
    if c.gamemode.is_empty() {
        return Err(format!("no --gamemode\n{USAGE}"));
    }
    if !c
        .gamemode
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err(format!("invalid gamemode id {}", c.gamemode));
    }
    c.db = db.unwrap_or_else(|| default_db(&root, &c.gamemode));
    if c.collision.is_none() && c.cache.is_none() {
        return Err(format!("no --cache or --collision\n{USAGE}"));
    }
    Ok(c)
}

/// `$RUNIC_DATA_DIR/gamemodes/<gamemode>/game.sqlite`, the data root defaulting to `.runic`
/// (tools/runtime-paths.mjs resolves the same way).
fn default_db(root: &std::path::Path, gamemode: &str) -> PathBuf {
    std::env::var_os("RUNIC_DATA_DIR")
        .map_or_else(|| root.join(".runic"), PathBuf::from)
        .join("gamemodes")
        .join(gamemode)
        .join("game.sqlite")
}

/// `kit-server operator ...`: queues one operator action and exits.
fn operator(args: &[String]) -> Result<(), String> {
    let (mut gamemode, mut db, mut name) = (None, None, "console".to_string());
    let mut rest = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--gamemode" => gamemode = Some(it.next().ok_or(USAGE)?.clone()),
            "--db" => db = Some(PathBuf::from(it.next().ok_or(USAGE)?)),
            "--as" => name = it.next().ok_or(USAGE)?.clone(),
            _ => rest.push(a.clone()),
        }
    }
    let gamemode = gamemode.ok_or(USAGE)?;
    let db = db.unwrap_or_else(|| default_db(&workspace_root(), &gamemode));
    if let [verb, account] = &rest[..]
        && verb == "erase"
    {
        console::erase(&db, &gamemode, account)?;
        eprintln!(
            "kit-server: erased {account}'s journal key in {}",
            db.display()
        );
        return Ok(());
    }
    if let [verb, pack] = &rest[..]
        && verb == "upgrade"
    {
        let id = console::upgrade(&db, &gamemode, &name, std::path::Path::new(pack))?;
        eprintln!("kit-server: queued an upgrade of world {gamemode} to pack {id}");
        return Ok(());
    }
    if let [verb, json] = &rest[..]
        && verb == "actions"
    {
        let actions: Vec<OperatorAction> =
            serde_json::from_str(json).map_err(|e| format!("actions: {e}"))?;
        for action in &actions {
            console::queue(&db, &gamemode, &name, action)?;
        }
        eprintln!(
            "kit-server: queued {} actions for world {gamemode} in {}",
            actions.len(),
            db.display()
        );
        return Ok(());
    }
    if let [verb, account, rank] = &rest[..]
        && verb == "rank"
    {
        let rank = kit_sim::Rank::parse(rank).ok_or_else(|| {
            format!(
                "rank: one of {}",
                kit_sim::Rank::ALL.map(|r| r.as_str()).join(", ")
            )
        })?;
        auth::Accounts::open(&db)
            .map_err(|e| e.to_string())?
            .set_rank(account, rank)?;
        eprintln!(
            "kit-server: {account} is now {}; it applies at their next login",
            rank.as_str()
        );
        return Ok(());
    }
    if let [verb] = &rest[..]
        && verb == "clear-characters"
    {
        let cleared = auth::Accounts::open(&db)
            .and_then(|a| a.clear_characters())
            .map_err(|e| e.to_string())?;
        eprintln!(
            "kit-server: cleared the characters in {}; {cleared} accounts now wait for a mint",
            db.display()
        );
        return Ok(());
    }
    let action = console::action(&rest)?;
    console::queue(&db, &gamemode, &name, &action)?;
    eprintln!(
        "kit-server: queued {action:?} for world {gamemode} in {}",
        db.display()
    );
    Ok(())
}

/// The world row: created once with the only wall-clock read and OS randomness it will have.
fn world_state(store: &mut SqliteStore, world: &str, tick_ms: u64) -> Result<WorldState, String> {
    if let Some(s) = store.world_state(world).map_err(|e| e.to_string())? {
        return Ok(s);
    }
    let s = WorldState {
        world: world.into(),
        tick: 0,
        genesis_ms: auth::now_ms() as u64,
        tick_ms,
        secret: auth::random_bytes::<32>(),
    };
    store.put_world_state(&s).map_err(|e| e.to_string())?;
    Ok(s)
}

/// The pack's files (`--pack`, with `--pack-data` or the data beside it), or none for a sim
/// fixture (`--content`).
fn pack_files(c: &Config) -> Result<Option<PackFiles>, String> {
    let Some(pack) = &c.pack else {
        return Ok(None);
    };
    if c.content.is_some() {
        return Err("--content runs a sim fixture without a pack: drop --pack".into());
    }
    let files = PackFiles::read(pack, &c.pack_data).map_err(|e| format!("content pack: {e}"))?;
    eprintln!("kit-server: content pack {}", pack.display());
    Ok(Some(files))
}

/// What a world is built from, and the pack's files. `row` gives the world row, from the store
/// and the content's tick length.
fn genesis(
    c: &Config,
    store: &mut SqliteStore,
    row: impl FnOnce(&mut SqliteStore, u64) -> Result<WorldState, String>,
) -> Result<(Genesis, Option<PackFiles>), String> {
    let defs = c
        .cache
        .as_deref()
        .map(kit_cache::Definitions::open_dat2)
        .transpose()
        .map_err(|e| format!("cache: {e}"))?
        .map(Arc::new);
    let files = pack_files(c)?;
    let (content, pack) = match (&files, &c.content) {
        (Some(files), _) => {
            let (content, pack) = files.load(defs.clone())?;
            (content, Some(pack))
        }
        (None, Some(fixture)) => {
            let text = std::fs::read_to_string(fixture)
                .map_err(|e| format!("{}: {e}", fixture.display()))?;
            let json =
                serde_json::from_str(&text).map_err(|e| format!("{}: {e}", fixture.display()))?;
            eprintln!("kit-server: content data {}", fixture.display());
            (Content::of(&json)?, None)
        }
        (None, None) => {
            return Err(
                "no content data: pass --pack <pack.js> or --content <fixture.json>".into(),
            );
        }
    };
    let Content {
        mut rules,
        npcs,
        files: content_files,
    } = content;
    let collision = match (&c.collision, &defs) {
        (_, Some(defs)) => collision::from_defs(defs),
        (Some(dir), None) => replay::load_collision(dir).map_err(|e| format!("collision: {e}"))?,
        (None, None) => unreachable!("config requires --cache or --collision"),
    };
    let names = auth::Accounts::open(&c.db)
        .and_then(|a| a.directory())
        .map_err(|e| format!("{}: {e}", c.db.display()))?;
    let state = row(store, rules.tick_ms.unwrap_or(kit_core::DEFAULT_TICK_MS))?;
    rules.world_number = Some(c.world);
    let ruleset = (c.registry).choose(c.ruleset.as_deref(), pack.as_ref().map(|p| &p.manifest))?;
    let genesis = Genesis {
        state,
        gamemode: c.gamemode.clone(),
        ruleset,
        rules,
        npcs,
        collision,
        content_files: if pack.is_some() {
            BTreeMap::new()
        } else {
            content_files
        },
        pack,
        registry: c.registry.clone(),
        saves: store.all_players().map_err(|e| e.to_string())?,
        names,
    };
    Ok((genesis, files))
}

fn boot(c: &Config, shared_tx: std::sync::mpsc::Sender<Arc<Shared>>) -> Result<Engine, String> {
    let mut store = SqliteStore::open(&c.db).map_err(|e| e.to_string())?;
    let (genesis, files) = genesis(c, &mut store, |store, tick_ms| {
        world_state(store, &c.gamemode, tick_ms)
    })?;
    let state = &genesis.state;
    eprintln!(
        "kit-server: world {} resumes after tick {} ({} npcs)",
        state.world,
        state.tick,
        genesis.npcs.len()
    );
    let shared = Arc::new(Shared::new(state.tick, state.genesis_ms, state.tick_ms));
    // The journal keeps every pack a world ran, so a replay loads the right one per epoch.
    if let Some(files) = &files {
        store
            .put_pack(&files.stored()?)
            .map_err(|e| e.to_string())?;
    }
    let engine = Engine::new(
        Arc::new(genesis),
        store,
        c.db.clone(),
        shared.clone(),
        CHECKPOINT_EVERY,
    )?;
    let _ = shared_tx.send(shared);
    Ok(engine)
}

/// The ways of signing in the game offers: `--sign-in`, else the pack manifest's `signIn`
/// (game.json), else a password.
fn sign_in_methods(c: &Config) -> Result<auth::Methods, String> {
    if let Some(list) = &c.sign_in {
        return auth::Methods::parse(list.split(',').filter(|m| !m.trim().is_empty()));
    }
    let Some(pack) = &c.pack else {
        return Ok(auth::Methods::default());
    };
    let path = pack.with_extension("manifest.json");
    let manifest: serde_json::Value = std::fs::read_to_string(&path)
        .map_err(|e| e.to_string())
        .and_then(|text| serde_json::from_str(&text).map_err(|e| e.to_string()))
        .map_err(|e| format!("{}: {e}", path.display()))?;
    match &manifest["signIn"] {
        serde_json::Value::Null => Ok(auth::Methods::default()),
        list => {
            let names: Vec<String> = serde_json::from_value(list.clone())
                .map_err(|e| format!("{}: signIn: {e}", path.display()))?;
            auth::Methods::parse(names.iter().map(String::as_str))
        }
    }
}

fn run(c: Config) -> Result<(), String> {
    let methods = sign_in_methods(&c)?;
    if let Some(dir) = c.db.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let accounts = auth::Accounts::open(&c.db).map_err(|e| format!("{}: {e}", c.db.display()))?;
    eprintln!("kit-server: database {}", c.db.display());
    let addr = format!("{}:{}", c.host, c.port);
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    let listener = rt
        .block_on(tokio::net::TcpListener::bind(&addr))
        .map_err(|e| format!("bind {addr}: {e}"))?;

    // A bad anchor configuration stops the boot: epochs not posted are never evidence.
    #[cfg(feature = "chain")]
    let poster = rt
        .block_on(crate::anchor::Poster::from_env(&c.db, &c.gamemode))
        .map_err(|e| format!("anchor poster: {e}"))?;
    #[cfg(feature = "chain")]
    if let Some(poster) = poster {
        rt.spawn(poster.run());
    }

    #[cfg(feature = "chain")]
    let (db, world) = (c.db.clone(), c.gamemode.clone());
    let revision = c.revision;
    // The world lives on its own thread; it is built there and never crosses threads.
    let (shared_tx, shared_rx) = std::sync::mpsc::channel();
    let ticker = std::thread::Builder::new()
        .name("tick".into())
        .spawn(move || boot(&c, shared_tx).and_then(Engine::run))
        .map_err(|e| e.to_string())?;
    let Ok(shared) = shared_rx.recv() else {
        return ticker.join().map_err(|_| "tick thread panicked")?;
    };
    let guests = std::env::var("RUNIC_GUESTS").map_or(true, |v| v.trim() != "0");
    let gateway = net::Gateway::new(
        shared.clone(),
        accounts,
        auth::SignIn::from_env(),
        methods,
        guests,
        revision,
    );
    #[cfg(feature = "chain")]
    if let Some(characters) = crate::character::Characters::from_env(
        gateway.accounts.clone(),
        shared.clone(),
        &db,
        &world,
    )
    .map_err(|e| format!("characters: {e}"))?
    {
        let _ = gateway.characters.set(characters.lookup());
        rt.spawn(characters.run());
    }
    rt.spawn(gateway.serve(listener));
    crate::event("listening", serde_json::json!({ "addr": addr }));
    let stop = shared.clone();
    rt.spawn(async move {
        let _ = tokio::signal::ctrl_c().await;
        eprintln!("kit-server: shutting down");
        stop.shutdown.store(true, Ordering::SeqCst);
    });
    let result = ticker.join().map_err(|_| "tick thread panicked")?;
    rt.shutdown_background();
    result
}

/// `kit-server verify-anchor`: changes nothing, and refuses a database with no such world.
#[cfg(feature = "chain")]
fn verify_anchor(c: Config) -> Result<(), String> {
    use crate::anchor;
    if !c.db.exists() {
        return Err(format!("{}: no such database", c.db.display()));
    }
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    let posted = rt.block_on(anchor::posted_from_env(&c.gamemode))?;
    let mut store = SqliteStore::open(&c.db).map_err(|e| e.to_string())?;
    let (base, _) = genesis(&c, &mut store, |store, _| {
        (store.world_state(&c.gamemode).map_err(|e| e.to_string())?).ok_or(format!(
            "no world {} in {}",
            c.gamemode,
            c.db.display()
        ))
    })?;
    let ticks = anchor::check_epochs(&mut store, &base, &posted)?;
    let Some(last) = posted.last() else {
        eprintln!("kit-server: nothing is posted for world {}", c.gamemode);
        return Ok(());
    };
    eprintln!(
        "kit-server: world {}: {} epochs, through tick {}, match the journal, packs and {ticks} replayed ticks",
        c.gamemode,
        posted.len(),
        last.endTick
    );
    Ok(())
}

const REPLAY_USAGE: &str = "usage: kit-server replay [--ruleset name] (--json <fixture.json> | --db <game.sqlite> --world <id> --content <content.json>) --collision <dir>";

/// `kit-server replay`: replays a journal without content and prints, per tick, the world's
/// state root and the SHA-256 of each player's outbound bytes.
fn replay_journal(args: &[String], registry: &Registry) -> Result<(), String> {
    let read_json = |path: &PathBuf| -> Result<serde_json::Value, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
    };
    let (mut json, mut db, mut world, mut content, mut collision) = (None, None, None, None, None);
    let mut ruleset = "default".to_string();
    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let value = it.next().ok_or(REPLAY_USAGE)?;
        match flag.as_str() {
            "--ruleset" => ruleset = value.clone(),
            "--json" => json = Some(PathBuf::from(value)),
            "--db" => db = Some(PathBuf::from(value)),
            "--world" => world = Some(value.clone()),
            "--content" => content = Some(PathBuf::from(value)),
            "--collision" => collision = Some(PathBuf::from(value)),
            _ => return Err(REPLAY_USAGE.into()),
        }
    }
    let ruleset = registry.named(&ruleset)?;
    let collision = collision.ok_or(REPLAY_USAGE)?;
    let collision = replay::load_collision(&collision).map_err(|e| e.to_string())?;
    let mut r = match (json, db) {
        (Some(json), None) => replay::from_json(&read_json(&json)?, collision, ruleset)?,
        (None, Some(db)) => crate::store::replay(
            &db,
            &world.ok_or(REPLAY_USAGE)?,
            &read_json(&content.ok_or(REPLAY_USAGE)?)?,
            collision,
            ruleset,
        )?,
        _ => return Err(REPLAY_USAGE.into()),
    };
    for entry in &r.journal {
        let out = r
            .world
            .tick(entry, &mut r.store, &mut NoContent)
            .map_err(|e| format!("tick {}: {e}", entry.tick))?;
        println!(
            "tick {} root {}",
            entry.tick,
            hex(&r.world.state_root(&mut NoContent))
        );
        for &id in out.players.keys() {
            let name = r.world.players.get(&id).map_or("-", |p| p.name.as_str());
            println!(
                "  {id} {name} {}",
                hex(&Sha256::digest(kit_protocol::codec::encode(&out.frame(id))))
            );
        }
    }
    Ok(())
}

/// Runs the command line with the rulesets and minigames of `registry`.
pub fn main(registry: Registry) -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("operator") => operator(&args[1..]),
        Some("replay") => replay_journal(&args[1..], &registry),
        #[cfg(feature = "chain")]
        Some("verify-anchor") => {
            config(args[1..].iter().cloned(), registry).and_then(verify_anchor)
        }
        _ => config(args.iter().cloned(), registry).and_then(run),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("kit-server: {e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod path_tests {
    use super::*;

    #[test]
    fn the_workspace_is_found_from_a_nested_directory() {
        let root = std::env::temp_dir().join(format!("runic-paths-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("engine/nested")).unwrap();
        std::fs::write(root.join("Cargo.toml"), "[workspace]").unwrap();
        std::fs::write(root.join("package.json"), r#"{"name":"runic"}"#).unwrap();
        assert_eq!(workspace_root_from(&root.join("engine/nested")), root);
        std::fs::remove_dir_all(root).unwrap();
    }
}
