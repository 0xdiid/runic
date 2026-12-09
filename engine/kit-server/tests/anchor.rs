//! The anchor poster against the real contracts on a local chain. Skips without Foundry's anvil
//! and forge or without contracts/dependencies (`forge soldeer install`).

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use alloy::network::EthereumWallet;
use alloy::primitives::{Address, B256, keccak256};
use alloy::providers::{DynProvider, Provider, ProviderBuilder};
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use alloy::sol_types::SolValue;
use kit_core::JournalEntry;
use kit_server::anchor::{Anchor, Poster, journal_commitment, pack_hash, posted_epochs, world_id};
use kit_server::store::{Epoch, SqliteStore};

sol! {
    #[sol(rpc)]
    contract Directory {
        function set(bytes32 name, address target) external;
        function hash() external view returns (bytes32);
    }
}

// Anvil's published development accounts.
const OWNER_KEY: &str = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const POSTER_KEY: &str = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const WORLD: &str = "anchor-test";
const PACK: &str = "content:data";
const SNAPSHOT: &[u8] = b"snapshot";

struct Chain {
    anvil: Child,
    url: String,
    owner: DynProvider,
    anchor: Address,
    directory: Address,
}

impl Drop for Chain {
    fn drop(&mut self) {
        let _ = self.anvil.kill();
        let _ = self.anvil.wait();
    }
}

fn contracts() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../contracts")
}

fn has(tool: &str) -> bool {
    Command::new(tool).arg("--version").output().is_ok()
}

fn signer(key: &str) -> PrivateKeySigner {
    key.parse().unwrap()
}

fn wallet(key: &str) -> EthereumWallet {
    signer(key).into()
}

fn forge_create(url: &str, contract: &str, arg: Address) -> Address {
    let out = Command::new("forge")
        .args(["create", contract, "--broadcast", "--json"])
        .args(["--rpc-url", url, "--private-key", OWNER_KEY])
        .args(["--constructor-args", &arg.to_string()])
        .current_dir(contracts())
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    let json = stdout
        .find('{')
        .unwrap_or_else(|| panic!("{}", String::from_utf8_lossy(&out.stderr)));
    let v: serde_json::Value = serde_json::from_str(&stdout[json..]).unwrap();
    v["deployedTo"].as_str().unwrap().parse().unwrap()
}

/// A local chain with a Directory and an Anchor; `poster` may post.
async fn chain(poster: Address) -> Option<Chain> {
    if !has("anvil") || !has("forge") || !contracts().join("dependencies").exists() {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI needs anvil, forge and contracts/dependencies"
        );
        eprintln!("skipping: needs anvil, forge and contracts/dependencies");
        return None;
    }
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let anvil = Command::new("anvil")
        .args(["--port", &port.to_string(), "--silent"])
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let url = format!("http://127.0.0.1:{port}");
    let owner = ProviderBuilder::new()
        .wallet(wallet(OWNER_KEY))
        .connect_http(url.parse().unwrap())
        .erased();
    let started = Instant::now();
    while owner.get_chain_id().await.is_err() {
        assert!(started.elapsed() < Duration::from_secs(20), "anvil is down");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let directory = forge_create(
        &url,
        "src/Directory.sol:Directory",
        signer(OWNER_KEY).address(),
    );
    let anchor = forge_create(&url, "src/Anchor.sol:Anchor", directory);
    let c = Chain {
        anvil,
        url,
        owner,
        anchor,
        directory,
    };
    c.authorize(poster).await;
    Some(c)
}

impl Chain {
    async fn authorize(&self, poster: Address) {
        Directory::new(self.directory, &self.owner)
            .set(keccak256("anchorPoster"), poster)
            .send()
            .await
            .unwrap()
            .get_receipt()
            .await
            .unwrap();
    }

    async fn latest(&self) -> Anchor::Epoch {
        Anchor::new(self.anchor, &self.owner)
            .latest(world_id(WORLD))
            .call()
            .await
            .unwrap()
    }

    fn poster(&self, db: &Path) -> Poster {
        Poster::new(db, WORLD, &self.url, 31337, self.anchor, wallet(POSTER_KEY)).unwrap()
    }
}

fn db(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kit-anchor-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("game.sqlite")
}

fn root(tick: u64) -> [u8; 32] {
    keccak256(format!("root {tick}")).0
}

/// A world with a boot epoch, a journal through `to` and a checkpoint at each of `rows`. `salt`
/// makes a different journal.
fn seed(path: &Path, to: u64, rows: &[u64], salt: u8) -> SqliteStore {
    let mut s = SqliteStore::open(path).unwrap();
    s.put_epoch(
        WORLD,
        &Epoch {
            start: 0,
            pack: PACK.into(),
            reason: "boot".into(),
            snapshot: SNAPSHOT.to_vec(),
        },
    )
    .unwrap();
    extend(&mut s, 1, to, rows, salt);
    s
}

/// What a restart at `tick` leaves: a new epoch, and the row rewritten to the resumed root.
fn restart(s: &mut SqliteStore, tick: u64, snapshot: &[u8]) {
    let epoch = Epoch {
        start: tick,
        pack: PACK.into(),
        reason: "boot".into(),
        snapshot: snapshot.to_vec(),
    };
    s.put_epoch(WORLD, &epoch).unwrap();
    let resumed = keccak256(snapshot).0;
    s.put_validated(WORLD, tick, &[], Some((tick, &resumed, None)))
        .unwrap();
}

fn extend(s: &mut SqliteStore, from: u64, to: u64, rows: &[u64], salt: u8) {
    for tick in from..=to {
        let mut e = JournalEntry::new(WORLD.into(), tick, Vec::new());
        e.inputs_root[0] ^= salt;
        s.append_sealed(&e, &[]).unwrap();
    }
    for &tick in rows {
        s.put_validated(WORLD, tick, &[], Some((tick, &root(tick), None)))
            .unwrap();
    }
}

#[tokio::test]
async fn posts_each_checkpoint_and_resumes_where_the_chain_stands() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("post");
    let mut store = seed(&path, 200, &[0, 100, 200], 0);
    let mut poster = c.poster(&path);

    assert!(poster.step().await.unwrap());
    let first = c.latest().await;
    assert_eq!(
        (first.epoch, first.startTick, first.endTick),
        (1, 1, 100),
        "the log starts from the first checkpoint"
    );
    assert_eq!(first.prevRoot, B256::from(root(0)));
    assert_eq!(first.newRoot, B256::from(root(100)));
    assert_eq!(first.packHash, pack_hash(PACK));
    assert_eq!(
        first.directoryHash,
        Directory::new(c.directory, &c.owner)
            .hash()
            .call()
            .await
            .unwrap()
    );
    let mut bytes = Vec::new();
    for (tick, root) in store.inputs_roots(WORLD, 1, 100).unwrap() {
        bytes.extend(tick.to_be_bytes());
        bytes.extend(root);
    }
    assert_eq!(bytes.len(), 100 * 40);
    // The boot epoch begins at tick 1, so its snapshot is committed in this range.
    bytes.extend(0u64.to_be_bytes());
    bytes.extend(keccak256(PACK));
    bytes.extend(keccak256(SNAPSHOT));
    assert_eq!(first.journalCommitment, keccak256(&bytes));

    assert!(poster.step().await.unwrap());
    assert!(!poster.step().await.unwrap(), "nothing left to post");
    let second = c.latest().await;
    assert_eq!(
        (second.epoch, second.startTick, second.endTick),
        (2, 101, 200)
    );
    assert_eq!(second.prevRoot, first.newRoot);

    // Another world's epoch, and more blocks than one log read covers, change nothing.
    let posting = ProviderBuilder::new()
        .wallet(wallet(POSTER_KEY))
        .connect_http(c.url.parse().unwrap())
        .erased();
    let other = keccak256("another world");
    Anchor::new(c.anchor, &posting)
        .post(
            other,
            1,
            1,
            1,
            B256::ZERO,
            B256::ZERO,
            B256::ZERO,
            B256::ZERO,
        )
        .send()
        .await
        .unwrap()
        .get_receipt()
        .await
        .unwrap();
    let _: serde_json::Value = c
        .owner
        .raw_request("anvil_mine".into(), ("0x12C",))
        .await
        .unwrap();
    extend(&mut store, 201, 250, &[250], 0);
    assert!(poster.step().await.unwrap());
    let third = c.latest().await;

    // The event log says the same as the contract, and a log read too late is refused.
    let log = posted_epochs(&c.owner, 31337, c.anchor, WORLD, 0, 2)
        .await
        .unwrap();
    assert_eq!(log.len(), 3, "this world's epochs, across the mined blocks");
    for (read, stored) in log.iter().zip([&first, &second, &third]) {
        assert_eq!(read.abi_encode(), stored.abi_encode());
    }
    let head = c.owner.get_block_number().await.unwrap();
    let err = posted_epochs(&c.owner, 31337, c.anchor, WORLD, head + 1, 200)
        .await
        .unwrap_err();
    assert!(err.contains("end at 0"), "{err}");
    let err = posted_epochs(&c.owner, 84532, c.anchor, WORLD, 0, 200)
        .await
        .unwrap_err();
    assert!(err.contains("31337"), "{err}");

    // A restart reads its place from the chain, with no local state.
    let mut restarted = c.poster(&path);
    assert!(!restarted.step().await.unwrap());
    extend(&mut store, 251, 300, &[300], 0);
    assert!(restarted.step().await.unwrap());
    assert_eq!(c.latest().await.epoch, 4);
}

/// A restart resumes to another root at the same tick (the sandbox is rebuilt). The log keeps
/// chaining from what it posted, and the snapshot it resumed from goes in the next commitment.
#[tokio::test]
async fn a_restart_at_the_posted_tick_chains_and_is_committed() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("rewrite");
    let mut store = seed(&path, 100, &[0, 100], 0);
    let mut poster = c.poster(&path);
    assert!(poster.step().await.unwrap());
    let posted = c.latest().await.newRoot;

    restart(&mut store, 100, b"resumed");
    extend(&mut store, 101, 200, &[200], 0);
    assert!(c.poster(&path).step().await.unwrap());
    let after = c.latest().await;
    assert_eq!(after.prevRoot, posted);

    let mut bytes = Vec::new();
    for (tick, root) in store.inputs_roots(WORLD, 101, 200).unwrap() {
        bytes.extend(tick.to_be_bytes());
        bytes.extend(root);
    }
    bytes.extend(100u64.to_be_bytes());
    bytes.extend(keccak256(PACK));
    bytes.extend(keccak256(b"resumed"));
    assert_eq!(after.journalCommitment, keccak256(&bytes));

    // Editing that snapshot afterwards no longer matches what was posted.
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute(
        "UPDATE epochs SET snapshot = x'00' WHERE start_tick = 100",
        [],
    )
    .unwrap();
    let err = c.poster(&path).step().await.unwrap_err();
    assert!(err.contains("another journal"), "{err}");
}

/// Two worlds idle over the same ticks commit to the same journal; only the root tells them apart.
#[tokio::test]
async fn an_idle_world_with_another_root_stops_the_poster() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("idle");
    let mut store = seed(&path, 100, &[0, 100], 0);
    assert!(c.poster(&path).step().await.unwrap());
    extend(&mut store, 101, 200, &[200], 0);
    assert!(c.poster(&path).step().await.unwrap());
    assert_eq!(c.latest().await.epoch, 2);

    let other = db("idle-other");
    let mut store = seed(&other, 200, &[], 0);
    let fake = keccak256("another world").0;
    for tick in [0, 100, 200, 300] {
        if tick == 300 {
            extend(&mut store, 201, 300, &[], 0);
        }
        store
            .put_validated(WORLD, tick, &[], Some((tick, &fake, None)))
            .unwrap();
    }
    let err = c.poster(&other).step().await.unwrap_err();
    assert!(err.contains("another root"), "{err}");
    assert_eq!(c.latest().await.epoch, 2, "nothing was posted");
}

#[tokio::test]
async fn the_pack_hash_follows_the_pack_that_ran_the_last_tick() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("packs");
    let mut store = seed(&path, 100, &[0, 100], 0);
    let upgraded = Epoch {
        start: 100,
        pack: "next:pack".into(),
        reason: "upgrade".into(),
        snapshot: b"at 100".to_vec(),
    };
    store.put_epoch(WORLD, &upgraded).unwrap();
    extend(&mut store, 101, 200, &[200], 0);
    let mut poster = c.poster(&path);
    assert!(poster.step().await.unwrap());
    assert_eq!(
        c.latest().await.packHash,
        pack_hash(PACK),
        "tick 100 ran the old pack"
    );
    assert!(poster.step().await.unwrap());
    assert_eq!(c.latest().await.packHash, pack_hash("next:pack"));
}

/// The production path: env vars, a real keystore, a password file ending in a newline. This is
/// the only test in this binary that touches the environment.
#[tokio::test]
async fn the_environment_configures_the_poster() {
    if !has("cast") {
        assert!(std::env::var_os("CI").is_none(), "CI needs cast");
        return;
    }
    let path = db("env");
    let dir = path.parent().unwrap().to_path_buf();
    let run = |args: &[&str]| {
        let out = Command::new("cast").args(args).output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    run(&[
        "wallet",
        "new",
        dir.to_str().unwrap(),
        "poster",
        "--unsafe-password",
        "secret",
    ]);
    let keystore = dir.join("poster");
    let address: Address = run(&[
        "wallet",
        "address",
        "--keystore",
        keystore.to_str().unwrap(),
        "--password",
        "secret",
    ])
    .parse()
    .unwrap();
    let password = dir.join("password");
    std::fs::write(&password, "secret\n").unwrap();

    let Some(c) = chain(address).await else {
        return;
    };
    let _: serde_json::Value = c
        .owner
        .raw_request("anvil_setBalance".into(), (address, "0xDE0B6B3A7640000"))
        .await
        .unwrap();
    let _store = seed(&path, 100, &[0, 100], 0);
    let set = |k: &str, v: &str| unsafe { std::env::set_var(k, v) };
    let from_env = || Poster::from_env(&path, WORLD);

    unsafe { std::env::remove_var("RUNIC_ANCHOR") };
    assert!(from_env().await.unwrap().is_none(), "off when unset");
    set("RUNIC_ANCHOR", "");
    assert!(from_env().await.unwrap().is_none(), "off when empty");

    set("RUNIC_ANCHOR", &c.anchor.to_string());
    set("RUNIC_CHAIN_ID", "31337");
    set("RUNIC_RPC_URL", &c.url);
    set("RUNIC_ANCHOR_SIGNER", "nonsense");
    assert!(from_env().await.is_err(), "a bad signer stops the boot");

    set(
        "RUNIC_ANCHOR_SIGNER",
        &format!("keystore:{}", keystore.display()),
    );
    set("RUNIC_ANCHOR_PASSWORD_FILE", "/nonexistent");
    assert!(
        from_env().await.is_err(),
        "a missing password stops the boot"
    );

    set("RUNIC_ANCHOR_PASSWORD_FILE", password.to_str().unwrap());
    let mut poster = from_env().await.unwrap().expect("configured");
    assert!(poster.step().await.unwrap(), "the keystore's key can post");
    assert_eq!(c.latest().await.epoch, 1);
}

#[tokio::test]
async fn an_unauthorized_poster_retries_until_the_council_names_it() {
    let Some(c) = chain(signer(OWNER_KEY).address()).await else {
        return;
    };
    let path = db("retry");
    let _store = seed(&path, 200, &[0, 100, 200], 0);

    let mut poster = c.poster(&path);
    // Repeated: a failed post must not use up a nonce, or the next one waits behind the gap.
    for _ in 0..5 {
        let err = poster.step().await.unwrap_err();
        assert!(err.contains("NotPoster"), "{err}");
    }
    assert_eq!(c.latest().await.epoch, 0);

    // The loop outlives the failure and catches up on both rows, in order.
    let running = tokio::spawn(poster.run());
    tokio::time::sleep(Duration::from_millis(500)).await;
    c.authorize(signer(POSTER_KEY).address()).await;
    let started = Instant::now();
    while c.latest().await.epoch < 2 {
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "never caught up"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    running.abort();
    assert_eq!(c.latest().await.endTick, 200);
}

#[tokio::test]
async fn an_rpc_failure_hides_the_url_and_a_fresh_poster_still_posts() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("rpc");
    let _store = seed(&path, 100, &[0, 100], 0);
    let mut down = Poster::new(
        &path,
        WORLD,
        "http://127.0.0.1:1/v2/SECRET",
        31337,
        c.anchor,
        wallet(POSTER_KEY),
    )
    .unwrap();
    let err = down.step().await.unwrap_err();
    assert!(err.contains("<rpc url>"), "{err}");
    assert!(!err.contains("SECRET"), "the URL may hold a key: {err}");
    assert!(c.poster(&path).step().await.unwrap());
    assert_eq!(c.latest().await.epoch, 1);
}

#[tokio::test]
async fn the_wrong_chain_is_refused() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("wrong-chain");
    let _store = seed(&path, 100, &[0, 100], 0);
    let mut poster =
        Poster::new(&path, WORLD, &c.url, 84532, c.anchor, wallet(POSTER_KEY)).unwrap();
    let err = poster.step().await.unwrap_err();
    assert!(err.contains("31337"), "{err}");
    assert_eq!(c.latest().await.epoch, 0);
}

/// A wrong key or chain stops the boot; an RPC that is down at boot does not.
#[tokio::test]
async fn the_boot_check_refuses_a_wrong_key_or_chain() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("boot-check");
    let _store = seed(&path, 100, &[0, 100], 0);
    let poster = |url: &str, chain_id, key| {
        Poster::new(&path, WORLD, url, chain_id, c.anchor, wallet(key)).unwrap()
    };
    poster(&c.url, 31337, POSTER_KEY).check().await.unwrap();

    let err = poster(&c.url, 31337, OWNER_KEY).check().await.unwrap_err();
    for key in [OWNER_KEY, POSTER_KEY] {
        assert!(err.contains(&signer(key).address().to_string()), "{err}");
    }
    let err = poster(&c.url, 84532, POSTER_KEY).check().await.unwrap_err();
    assert!(err.contains("31337"), "{err}");
    poster("http://127.0.0.1:1", 31337, POSTER_KEY)
        .check()
        .await
        .unwrap();
}

/// A database restored from before the last post, or a new world reusing the name, has another
/// history. Posting would fork the log, so the poster stops.
#[tokio::test]
async fn another_journal_stops_the_poster() {
    let Some(c) = chain(signer(POSTER_KEY).address()).await else {
        return;
    };
    let path = db("fork");
    let _store = seed(&path, 100, &[0, 100], 0);
    assert!(c.poster(&path).step().await.unwrap());

    let other = db("fork-other");
    let _store = seed(&other, 200, &[0, 100, 200], 1);
    let err = c.poster(&other).step().await.unwrap_err();
    assert!(err.contains("another journal"), "{err}");

    let behind = db("fork-behind");
    let _store = seed(&behind, 50, &[0, 50], 0);
    let err = c.poster(&behind).step().await.unwrap_err();
    assert!(err.contains("missing"), "{err}");
    assert_eq!(c.latest().await.epoch, 1, "nothing was posted");
}

#[test]
fn a_gap_in_the_journal_has_no_commitment() {
    let path = db("gap");
    let mut s = seed(&path, 10, &[], 0);
    assert!(journal_commitment(&mut s, WORLD, 1, 10).is_ok());
    assert!(journal_commitment(&mut s, WORLD, 1, 11).is_err());
    assert!(journal_commitment(&mut s, WORLD, 0, 10).is_err());
    assert_ne!(
        journal_commitment(&mut s, WORLD, 1, 9).unwrap(),
        journal_commitment(&mut s, WORLD, 2, 10).unwrap()
    );
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("DELETE FROM journal WHERE tick = 5", [])
        .unwrap();
    let err = journal_commitment(&mut s, WORLD, 1, 10).unwrap_err();
    assert!(err.contains("tick 5"), "{err}");
    conn.execute("UPDATE journal SET inputs_root = x'00' WHERE tick = 6", [])
        .unwrap();
    assert!(
        journal_commitment(&mut s, WORLD, 6, 6).is_err(),
        "a short root"
    );
}
