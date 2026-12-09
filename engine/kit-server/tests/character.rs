//! The purchase gate end to end: the real server, a local chain and a mock character token.
//! Skips without Foundry's anvil and forge or without contracts/dependencies.

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use alloy::network::EthereumWallet;
use alloy::primitives::{Address, U256};
use alloy::providers::{DynProvider, Provider, ProviderBuilder};
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use futures_util::{SinkExt, StreamExt};
use kit_protocol::codec::{decode, encode};
use kit_protocol::wire::{Downstream, Upstream};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

mod sign_in;
use sign_in::{did, token};

sol! {
    #[sol(rpc)]
    contract Mock {
        function mint(address to) external returns (uint256);
        function transferFrom(address from, address to, uint256 tokenId) external;
    }
}

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

// Anvil's published development accounts.
const MINTER: &str = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const SELLER: &str = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const BUYER: &str = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const GUEST_KEY: &str = "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDE";
/// The listener's confirmation depth (`CONFIRMATIONS` in src/character.rs).
const CONFIRMATIONS: u64 = 5;

struct Killed(Child);

impl Drop for Killed {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn address(key: &str) -> Address {
    key.parse::<PrivateKeySigner>().unwrap().address()
}

fn provider(url: &str, key: &str) -> DynProvider {
    let wallet: EthereumWallet = key.parse::<PrivateKeySigner>().unwrap().into();
    ProviderBuilder::new()
        .wallet(wallet)
        .connect_http(url.parse().unwrap())
        .erased()
}

struct Reply {
    success: bool,
    code: Option<i64>,
    name: Option<String>,
    session: Option<String>,
    /// (token id, name) to choose from.
    characters: Vec<(u64, Option<String>)>,
    ws: Ws,
}

struct World {
    _anvil: Killed,
    _server: Killed,
    url: String,
    token: Address,
    db: PathBuf,
    port: u16,
    /// A fresh address per login, so the rate limit stays out of the way.
    logins: u32,
}

impl World {
    async fn login(
        &mut self,
        username: &str,
        identity: &str,
        session: Option<&str>,
        guest: Option<&str>,
    ) -> Reply {
        self.login_as(username, identity, session, guest, None)
            .await
    }

    /// Logs in, waiting out the "already logged in" of a socket this test just dropped.
    async fn login_as(
        &mut self,
        username: &str,
        identity: &str,
        session: Option<&str>,
        guest: Option<&str>,
        character: Option<u64>,
    ) -> Reply {
        let started = Instant::now();
        loop {
            let reply = self
                .try_login(username, identity, session, guest, character)
                .await;
            if reply.code != Some(5) || started.elapsed() > Duration::from_secs(10) {
                return reply;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn try_login(
        &mut self,
        username: &str,
        identity: &str,
        session: Option<&str>,
        guest: Option<&str>,
        character: Option<u64>,
    ) -> Reply {
        self.send_login(Upstream::Login {
            username: username.into(),
            identity_token: identity.into(),
            revision: 237,
            session_token: session.map(str::to_owned),
            guest_key: guest.map(str::to_owned),
            character,
            password: None,
            create: false,
        })
        .await
    }

    /// One login on a fresh socket from a fresh address.
    async fn send_login(&mut self, login: Upstream) -> Reply {
        self.logins += 1;
        let mut req = format!("ws://127.0.0.1:{}", self.port)
            .into_client_request()
            .unwrap();
        let ip = format!("10.0.{}.{}", self.logins / 250, self.logins % 250);
        req.headers_mut().insert("x-real-ip", ip.parse().unwrap());
        let mut ws = loop {
            match connect_async(req.clone()).await {
                Ok((ws, _)) => break ws,
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        };
        ws.send(Message::Binary(encode(&login).into()))
            .await
            .unwrap();
        loop {
            let m = tokio::time::timeout(Duration::from_secs(15), ws.next())
                .await
                .expect("a reply within 15s")
                .expect("socket open")
                .expect("message");
            let Message::Binary(b) = m else { continue };
            if let Downstream::LoginResponse {
                success,
                error_code,
                display_name,
                session_token,
                characters,
                ..
            } = decode(&b).unwrap()
            {
                return Reply {
                    success,
                    code: error_code,
                    name: display_name,
                    session: session_token,
                    characters: characters
                        .into_iter()
                        .map(|c| (c.token_id, c.name))
                        .collect(),
                    ws,
                };
            }
        }
    }

    async fn mint(&self, to: Address) {
        let p = provider(&self.url, MINTER);
        Mock::new(self.token, &p)
            .mint(to)
            .send()
            .await
            .unwrap()
            .get_receipt()
            .await
            .unwrap();
    }

    /// A confirmed transfer.
    async fn transfer(&self, key: &str, to: Address, id: u64) {
        self.send_transfer(key, to, id).await;
        self.confirm().await;
    }

    /// An unconfirmed transfer; returns its block.
    async fn send_transfer(&self, key: &str, to: Address, id: u64) -> u64 {
        let p = provider(&self.url, key);
        Mock::new(self.token, &p)
            .transferFrom(address(key), to, U256::from(id))
            .send()
            .await
            .unwrap()
            .get_receipt()
            .await
            .unwrap()
            .block_number
            .unwrap()
    }

    /// Mines enough blocks for the listener to apply everything sent so far.
    async fn confirm(&self) {
        let _: serde_json::Value = provider(&self.url, MINTER)
            .raw_request("anvil_mine".into(), (CONFIRMATIONS,))
            .await
            .unwrap();
    }

    /// The last block the listener has applied.
    fn synced(&self) -> Option<u64> {
        let conn = rusqlite::Connection::open(&self.db).unwrap();
        conn.query_row("SELECT block FROM characters_sync", [], |r| r.get(0))
            .ok()
    }

    /// One HTTP request to the game port: (status, body).
    async fn get(&self, path: &str) -> (u16, String) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = loop {
            match TcpStream::connect(("127.0.0.1", self.port)).await {
                Ok(s) => break s,
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        };
        let request = format!("GET {path} HTTP/1.1\r\nHost: test\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut text = String::new();
        stream.read_to_string(&mut text).await.unwrap();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        (head[9..12].parse().unwrap(), body.to_string())
    }

    async fn metadata(&self, id: u64) -> Option<serde_json::Value> {
        let (status, body) = self.get(&format!("/api/character/{id}")).await;
        (status == 200).then(|| serde_json::from_str(&body).unwrap())
    }

    async fn wait_metadata(
        &self,
        id: u64,
        done: impl Fn(&serde_json::Value) -> bool,
    ) -> serde_json::Value {
        let started = Instant::now();
        loop {
            if let Some(doc) = self.metadata(id).await
                && done(&doc)
            {
                return doc;
            }
            assert!(
                started.elapsed() < Duration::from_secs(30),
                "metadata never changed"
            );
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    fn operator(&self, action: &[&str]) {
        let out = Command::new(env!("CARGO_BIN_EXE_kit-server"))
            .args(["operator", "--gamemode", "vanilla", "--db"])
            .arg(&self.db)
            .args(action)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn sql(&self, statement: &str) {
        let conn = rusqlite::Connection::open(&self.db).unwrap();
        conn.busy_timeout(Duration::from_secs(5)).unwrap();
        conn.execute(statement, []).unwrap();
    }

    /// Waits for the listener to record `owner` as the holder of `id`.
    async fn wait_for_owner(&self, id: i64, owner: Address) {
        self.confirm().await;
        let expected = format!("{owner:#x}");
        let started = Instant::now();
        loop {
            let conn = rusqlite::Connection::open(&self.db).unwrap();
            let row: Option<String> = conn
                .query_row(
                    "SELECT owner FROM characters WHERE token_id = ?1",
                    [id],
                    |r| r.get(0),
                )
                .ok();
            if row.as_deref() == Some(&expected) {
                return;
            }
            assert!(
                started.elapsed() < Duration::from_secs(30),
                "listener never saw it"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    fn row(&self, name: &str) -> (Option<String>, Option<i64>, Option<String>) {
        let conn = rusqlite::Connection::open(&self.db).unwrap();
        conn.query_row(
            "SELECT privy_did, character_token_id, character_account FROM accounts WHERE username = ?1",
            [name],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    }
}

async fn world(name: &str) -> Option<World> {
    let contracts = manifest().join("../../contracts");
    let has = |t: &str| Command::new(t).arg("--version").output().is_ok();
    if !has("anvil") || !has("forge") || !contracts.join("dependencies").exists() {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI needs anvil, forge and contracts/dependencies"
        );
        eprintln!("skipping: needs anvil, forge and contracts/dependencies");
        return None;
    }
    let chain_port = free_port();
    let anvil = Command::new("anvil")
        .args(["--port", &chain_port.to_string(), "--silent"])
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let anvil = Killed(anvil);
    let url = format!("http://127.0.0.1:{chain_port}");
    let started = Instant::now();
    while provider(&url, MINTER).get_chain_id().await.is_err() {
        assert!(started.elapsed() < Duration::from_secs(20), "anvil is down");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let out = Command::new("forge")
        .args([
            "create",
            "test/mocks/MockCharacterToken.sol:MockCharacterToken",
        ])
        .args([
            "--broadcast",
            "--json",
            "--rpc-url",
            &url,
            "--private-key",
            MINTER,
        ])
        .current_dir(&contracts)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    let json = stdout
        .find('{')
        .unwrap_or_else(|| panic!("{}", String::from_utf8_lossy(&out.stderr)));
    let created: serde_json::Value = serde_json::from_str(&stdout[json..]).unwrap();
    let token: Address = created["deployedTo"].as_str().unwrap().parse().unwrap();

    let dir = std::env::temp_dir().join(format!("kit-character-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("game.sqlite");
    let port = free_port();
    let fixtures = manifest().join("../fixtures");
    let server = Command::new(env!("CARGO_BIN_EXE_kit-server"))
        .args([
            "--port",
            &port.to_string(),
            "--host",
            "127.0.0.1",
            "--gamemode",
            "vanilla",
            "--sign-in",
            "password,wallet",
        ])
        .arg("--db")
        .arg(&db)
        .arg("--content")
        .arg(fixtures.join("sim-walk.json"))
        .arg("--collision")
        .arg(fixtures.join("collision"))
        // No site configured: the server takes a localhost page's sign-in.
        .env_remove("PLAY_DOMAIN")
        .env_remove("RUNIC_SIGN_IN_HOSTS")
        .env("RUNIC_CHARACTER_TOKEN", token.to_string())
        .env("RUNIC_CHARACTER_IMAGE", "https://art.test/{item}.png")
        .env("RUNIC_CHARACTER_MODEL", "https://art.test/{item}.glb")
        .env("RUNIC_CHARACTER_FROM_BLOCK", "0")
        .env("RUNIC_CHAIN_ID", "31337")
        .env("RUNIC_RPC_URL", &url)
        // The smallest chunk: every catch-up and fresh-mint read crosses chunk boundaries.
        .env("RUNIC_LOG_CHUNK", "1")
        .env_remove("RUNIC_ANCHOR")
        .env_remove("RUNIC_GUESTS")
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    Some(World {
        _anvil: anvil,
        _server: Killed(server),
        url,
        token,
        db,
        port,
        logins: 0,
    })
}

/// Waits for the server to close `ws` (the kick reaches it through the journal).
async fn closed(ws: &mut Ws, within: Duration) -> bool {
    tokio::time::timeout(within, async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                Some(Ok(_)) => {}
            }
        }
    })
    .await
    .is_ok()
}

#[tokio::test]
async fn buy_play_sell_and_hand_over() {
    let Some(mut w) = world("sale").await else {
        return;
    };
    let (seller, buyer) = (address(SELLER), address(BUYER));
    let (seller_token, buyer_token) = (token(SELLER), token(BUYER));

    // With characters on chain a password cannot stand in for the wallet that holds one, even
    // where the game offers passwords.
    let reply = w
        .send_login(Upstream::Login {
            username: "Pat".into(),
            identity_token: String::new(),
            revision: 237,
            session_token: None,
            guest_key: None,
            character: None,
            password: Some("correct horse".into()),
            create: true,
        })
        .await;
    assert_eq!((reply.success, reply.code), (false, Some(3)));
    let made: i64 = rusqlite::Connection::open(&w.db)
        .unwrap()
        .query_row("SELECT count(*) FROM accounts", [], |r| r.get(0))
        .unwrap();
    assert_eq!(made, 0, "no password account was made");

    // A guest plays. Signing in without a character changes nothing, so backing out of the price
    // leaves the guest playing.
    let guest = w.login("Pip", "", None, Some(GUEST_KEY)).await;
    assert!(guest.success);
    drop(guest);
    let reply = w.login("", &seller_token, None, Some(GUEST_KEY)).await;
    assert_eq!(reply.code, Some(32), "no character yet");
    assert!(w.row("pip").0.is_none(), "the guest is not claimed");
    assert!(
        w.login("", "", None, Some(GUEST_KEY)).await.success,
        "still a guest"
    );

    // The mint binds the guest's account to the wallet, with no waiting on the listener.
    w.mint(seller).await;
    let bought = w.login("", &seller_token, None, Some(GUEST_KEY)).await;
    assert!(bought.success, "{:?}", bought.code);
    assert_eq!(bought.name.as_deref(), Some("pip"));
    drop(bought);
    let (key, id, account) = w.row("pip");
    assert_eq!(key.as_deref(), Some(did(SELLER).as_str()));
    assert_eq!(id, Some(1));
    assert_eq!(
        account.as_deref(),
        Some(format!("{:#x}", Address::from_word(U256::from(0xA001u64).into())).as_str())
    );
    assert_eq!(
        w.login("Pip", "", None, Some(GUEST_KEY)).await.code,
        Some(31),
        "the claimed guest key no longer reaches the account"
    );

    let mut playing = w.login("", &seller_token, None, None).await;
    assert!(playing.success);
    let session = playing.session.clone().unwrap();
    playing
        .ws
        .send(Message::Binary(
            encode(&Upstream::Handshake { client_type: 0 }).into(),
        ))
        .await
        .unwrap();

    // The sale ends the session and the reconnect token, and clears the seller's claim.
    w.transfer(SELLER, buyer, 1).await;
    assert!(
        closed(&mut playing.ws, Duration::from_secs(30)).await,
        "the seller's session ends"
    );
    let reconnect = w.login("pip", "", Some(&session), None).await;
    assert_eq!(
        reconnect.code,
        Some(3),
        "the seller's reconnect token is dead"
    );
    assert_eq!(w.row("pip").0, None);
    assert_eq!(w.login("", &seller_token, None, None).await.code, Some(32));

    // The buyer gets the character at login, under its name.
    let handed = w.login("", &buyer_token, None, None).await;
    assert!(handed.success, "{:?}", handed.code);
    assert_eq!(handed.name.as_deref(), Some("pip"));
    assert_eq!(w.row("pip").0.as_deref(), Some(did(BUYER).as_str()));
    assert_eq!(w.row("pip").1, Some(1));
}

#[tokio::test]
async fn a_new_player_mints_then_names_their_character() {
    let Some(mut w) = world("name").await else {
        return;
    };
    let player = address(SELLER);
    let t = token(SELLER);
    assert_eq!(w.login("", &t, None, None).await.code, Some(32));
    w.mint(player).await;
    assert_eq!(
        w.login("", &t, None, None).await.code,
        Some(31),
        "asks for a name"
    );
    let named = w.login("Newt", &t, None, None).await;
    assert!(named.success);
    drop(named);
    assert_eq!(w.row("newt").1, Some(1));
    // Returning, with no name typed.
    assert!(w.login("", &t, None, None).await.success);

    // A second character: the player chooses, and a new one is theirs to name.
    w.mint(player).await;
    w.wait_for_owner(2, player).await;
    let choosing = w.login("", &t, None, None).await;
    assert_eq!(choosing.code, Some(33));
    assert_eq!(
        choosing.characters,
        [(1, Some("newt".to_string())), (2, None)],
        "the one they last played first"
    );
    assert_eq!(
        w.login_as("", &t, None, None, Some(2)).await.code,
        Some(31),
        "asks for a name"
    );
    let second = w.login_as("Second", &t, None, None, Some(2)).await;
    assert!(second.success, "{:?}", second.code);
    drop(second);
    assert_eq!(w.row("second").1, Some(2));
    assert_eq!(w.row("second").0.as_deref(), Some(did(SELLER).as_str()));

    // They can go back, and each keeps its own account. A token they do not hold just asks again.
    let choosing = w.login("", &t, None, None).await;
    assert_eq!(
        choosing.characters[0].0, 2,
        "the one they last played first"
    );
    assert_eq!(
        w.login_as("", &t, None, None, Some(99)).await.code,
        Some(33)
    );
    let first = w.login_as("", &t, None, None, Some(1)).await;
    assert_eq!(first.name.as_deref(), Some("newt"));
    drop(first);
    assert_eq!(w.row("newt").0.as_deref(), Some(did(SELLER).as_str()));
    assert_eq!(w.row("second").1, Some(2));

    // With one left there is nothing to choose.
    w.transfer(SELLER, address(BUYER), 1).await;
    w.wait_for_owner(1, address(BUYER)).await;
    let only = w.login("", &t, None, None).await;
    assert_eq!(only.name.as_deref(), Some("second"));
}

/// Anyone can send a token to any wallet; it asks the player, and moves nothing until they choose.
#[tokio::test]
async fn a_token_someone_sends_only_adds_a_choice() {
    let Some(mut w) = world("sent").await else {
        return;
    };
    let (victim, attacker) = (address(SELLER), address(BUYER));
    let victim_token = token(SELLER);
    let attacker_token = token(BUYER);
    w.mint(victim).await;
    drop(w.login("Victim", &victim_token, None, None).await);
    w.mint(attacker).await;
    drop(w.login("Attacker", &attacker_token, None, None).await);

    w.transfer(BUYER, victim, 2).await;
    w.wait_for_owner(2, victim).await;
    let choosing = w.login("", &victim_token, None, None).await;
    assert_eq!(
        choosing.characters,
        [
            (1, Some("victim".to_string())),
            (2, Some("attacker".to_string()))
        ]
    );
    assert_eq!(w.row("victim").0.as_deref(), Some(did(SELLER).as_str()));
    assert_eq!(
        w.row("attacker").0,
        None,
        "the sent account stays unclaimed"
    );

    let own = w.login_as("", &victim_token, None, None, Some(1)).await;
    assert_eq!(own.name.as_deref(), Some("victim"));
}

/// Buying a second character works at once: the buyer chooses it and gets its save.
#[tokio::test]
async fn a_second_character_can_be_bought_and_played_at_once() {
    let Some(mut w) = world("second").await else {
        return;
    };
    let (seller, buyer) = (address(SELLER), address(BUYER));
    let seller_token = token(SELLER);
    let buyer_token = token(BUYER);
    w.mint(buyer).await;
    drop(w.login("Mine", &buyer_token, None, None).await);
    w.mint(seller).await;
    drop(w.login("Used", &seller_token, None, None).await);

    w.transfer(SELLER, buyer, 2).await;
    w.wait_for_owner(2, buyer).await;
    let used = w.login_as("", &buyer_token, None, None, Some(2)).await;
    assert_eq!(used.name.as_deref(), Some("used"));
    drop(used);
    assert_eq!(w.row("used").0.as_deref(), Some(did(BUYER).as_str()));
    assert_eq!(w.row("mine").1, Some(1), "the first keeps its account");
}

/// The sale of a character that is not being played still ends what it should.
#[tokio::test]
async fn selling_a_character_not_in_play_leaves_the_other_alone() {
    let Some(mut w) = world("idle-sale").await else {
        return;
    };
    let t = token(SELLER);
    w.mint(address(SELLER)).await;
    drop(w.login("First", &t, None, None).await);
    w.mint(address(SELLER)).await;
    w.wait_for_owner(2, address(SELLER)).await;
    drop(w.login_as("Second", &t, None, None, Some(2)).await);

    w.transfer(SELLER, address(BUYER), 1).await;
    w.wait_for_owner(1, address(BUYER)).await;
    assert_eq!(w.row("first").0, None);
    assert_eq!(w.row("second").0.as_deref(), Some(did(SELLER).as_str()));
    let reply = w.login("", &t, None, None).await;
    assert_eq!(reply.name.as_deref(), Some("second"));
}

/// What a marketplace sees: the name, and a ban that follows the character through a sale.
#[tokio::test]
async fn metadata_shows_the_name_and_a_ban_through_a_sale() {
    let Some(mut w) = world("metadata").await else {
        return;
    };
    assert_eq!(w.metadata(1).await, None, "not minted");
    w.mint(address(SELLER)).await;
    w.wait_for_owner(1, address(SELLER)).await;
    let unplayed = w.metadata(1).await.unwrap();
    assert_eq!(unplayed["name"], "Character #1");
    assert_eq!(unplayed["attributes"][0]["value"], "Active");
    assert_eq!(unplayed["image"], "https://art.test/default.png");
    assert_eq!(unplayed["animation_url"], "https://art.test/default.glb");
    assert_eq!(w.get("/api/character/1x").await.0, 404);

    // A game socket on the same port still works.
    let seller = token(SELLER);
    let mut playing = w.login("Pip", &seller, None, None).await;
    assert!(playing.success);
    playing
        .ws
        .send(Message::Binary(
            encode(&Upstream::Handshake { client_type: 0 }).into(),
        ))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;

    // A ban kicks and saves; the metadata shows it, with its end.
    w.operator(&["ban", "Pip", "100000"]);
    assert!(
        closed(&mut playing.ws, Duration::from_secs(30)).await,
        "the ban ends the session"
    );
    let doc = w
        .wait_metadata(1, |d| d["attributes"][0]["value"] == "Banned")
        .await;
    assert_eq!(doc["name"], "Pip");
    assert!(doc.get("owner").is_none());
    assert_eq!(doc["attributes"][1]["trait_type"], "Banned until");
    assert!(doc["attributes"][1]["value"].as_u64().unwrap() > 1_000_000_000);

    // The ban goes with the sale, and the buyer sees it before they ever log in.
    w.transfer(SELLER, address(BUYER), 1).await;
    w.wait_for_owner(1, address(BUYER)).await;
    let sold = w.metadata(1).await.unwrap();
    assert_eq!(sold["attributes"][0]["value"], "Banned");
}

/// A login that has not sent its handshake is invisible to a kick, so the sale must end it too.
#[tokio::test]
async fn a_sale_ends_a_login_waiting_at_the_gate() {
    let Some(mut w) = world("gate").await else {
        return;
    };
    let seller = token(SELLER);
    w.mint(address(SELLER)).await;
    drop(w.login("Pip", &seller, None, None).await);
    let mut waiting = w.login("", &seller, None, None).await;
    assert!(waiting.success);

    w.transfer(SELLER, address(BUYER), 1).await;
    assert!(
        closed(&mut waiting.ws, Duration::from_secs(30)).await,
        "the waiting login ends"
    );
    let buyer = token(BUYER);
    let handed = w.login("", &buyer, None, None).await;
    assert!(handed.success, "{:?}", handed.code);
    assert_eq!(handed.name.as_deref(), Some("pip"));
}

/// A stale answer in the table: the listener missed a Transfer, and the login goes to the chain.
#[tokio::test]
async fn a_stale_owner_is_rechecked_against_the_chain() {
    let Some(mut w) = world("ttl").await else {
        return;
    };
    let (old, new) = (address(SELLER), address(BUYER));
    w.mint(new).await;
    w.wait_for_owner(1, new).await;
    w.sql(&format!(
        "UPDATE characters SET owner = '{old:#x}', checked_ms = 0 WHERE token_id = 1"
    ));
    let reply = w.login("", &token(SELLER), None, None).await;
    assert_eq!(reply.code, Some(32), "the chain says it is not theirs");
    w.wait_for_owner(1, new).await;
}

/// A holder plays on through an outage, on the table's last answer, however old.
#[tokio::test]
async fn a_known_character_plays_through_an_outage() {
    let Some(mut w) = world("outage").await else {
        return;
    };
    let t = token(SELLER);
    w.mint(address(SELLER)).await;
    drop(w.login("Known", &t, None, None).await);
    w.sql("UPDATE characters SET checked_ms = 0");
    drop(std::mem::replace(
        &mut w._anvil,
        Killed(Command::new("true").spawn().unwrap()),
    ));
    let reply = w.login("", &t, None, None).await;
    assert!(reply.success, "{:?}", reply.code);
    assert_eq!(reply.name.as_deref(), Some("known"));
}

#[tokio::test]
async fn an_unreachable_chain_never_offers_a_second_purchase() {
    let Some(mut w) = world("down").await else {
        return;
    };
    let t = token(SELLER);
    drop(std::mem::replace(
        &mut w._anvil,
        Killed(Command::new("true").spawn().unwrap()),
    ));
    let reply = w.login("", &t, None, None).await;
    assert_eq!(reply.code, Some(14), "try again, not buy");
}

/// A sale undone before it is confirmed, as a reorg would, kicks nobody. The listener trails head
/// and checks `ownerOf` before ending a session.
#[tokio::test]
async fn a_sale_undone_before_it_is_confirmed_kicks_nobody() {
    let Some(mut w) = world("undone").await else {
        return;
    };
    let seller = token(SELLER);
    w.mint(address(SELLER)).await;
    drop(w.login("Pip", &seller, None, None).await);
    let mut playing = w.login("", &seller, None, None).await;
    assert!(playing.success);
    playing
        .ws
        .send(Message::Binary(
            encode(&Upstream::Handshake { client_type: 0 }).into(),
        ))
        .await
        .unwrap();

    let sold = w.send_transfer(SELLER, address(BUYER), 1).await;
    tokio::time::sleep(Duration::from_secs(7)).await;
    assert!(
        w.synced().is_none_or(|b| b < sold),
        "the listener waits for confirmations"
    );
    let back = w.send_transfer(BUYER, address(SELLER), 1).await;
    w.confirm().await;
    let started = Instant::now();
    while w.synced().is_none_or(|b| b < back) {
        assert!(started.elapsed() < Duration::from_secs(30), "never synced");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(
        !closed(&mut playing.ws, Duration::from_secs(2)).await,
        "the seller plays on"
    );
    assert_eq!(w.row("pip").0.as_deref(), Some(did(SELLER).as_str()));
}
