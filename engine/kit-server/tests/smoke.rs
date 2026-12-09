//! End to end: start kit-server on a temporary database, connect over WebSocket speaking
//! protocol v2, log in, walk, and follow the local player in the frames' player info until it
//! stands on the clicked tile, one frame per tick with each envelope acknowledged. Then log
//! out, log back in with the session token and find the position saved.

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use kit_protocol::codec::{decode, encode};
use kit_protocol::wire::{self, Downstream, Envelope, Frame, Intent, ServerMessage, Upstream};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

mod sign_in;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures")
}

struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// A throwaway wallet (anvil's second account).
const WALLET_KEY: &str = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

fn identity_token() -> String {
    sign_in::token(WALLET_KEY)
}

fn login(username: &str, identity_token: &str, token: &str, guest_key: Option<&str>) -> Vec<u8> {
    encode(&Upstream::Login {
        username: username.into(),
        identity_token: identity_token.into(),
        revision: 237,
        session_token: (!token.is_empty()).then(|| token.into()),
        guest_key: guest_key.map(Into::into),
        character: None,
        password: None,
        create: false,
    })
}

fn password_login(username: &str, password: &str, create: bool) -> Vec<u8> {
    encode(&Upstream::Login {
        username: username.into(),
        identity_token: String::new(),
        revision: 237,
        session_token: None,
        guest_key: None,
        character: None,
        password: Some(password.into()),
        create,
    })
}

fn handshake() -> Vec<u8> {
    encode(&Upstream::Handshake { client_type: 0 })
}

fn envelope(seq: u32, intent: Intent) -> Vec<u8> {
    encode(&Upstream::Envelope(Envelope {
        target_tick: 0,
        seq,
        intents: vec![intent],
    }))
}

struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Bits<'_> {
    fn read(&mut self, n: usize) -> u32 {
        let mut v = 0;
        for _ in 0..n {
            let bit = self
                .data
                .get(self.pos / 8)
                .map_or(0, |b| (b >> (7 - self.pos % 8)) & 1);
            v = (v << 1) | u32::from(bit);
            self.pos += 1;
        }
        v
    }
}

const DIR: [(i32, i32); 8] = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
];
const RUN: [(i32, i32); 16] = [
    (-2, -2),
    (-1, -2),
    (0, -2),
    (1, -2),
    (2, -2),
    (-2, -1),
    (2, -1),
    (-2, 0),
    (2, 0),
    (-2, 1),
    (2, 1),
    (-2, 2),
    (-1, 2),
    (0, 2),
    (1, 2),
    (2, 2),
];

/// The local player's movement in a GPI packet when it is the only player in the local list
/// (its update is the first bit of whichever local pass holds it).
fn local_move(gpi: &[u8], at: (i32, i32)) -> (i32, i32) {
    let mut b = Bits { data: gpi, pos: 0 };
    if b.read(1) == 0 {
        return at;
    }
    b.read(1); // has blocks
    match b.read(2) {
        1 => {
            let d = DIR[b.read(3) as usize];
            (at.0 + d.0, at.1 + d.1)
        }
        2 => {
            let d = RUN[b.read(4) as usize];
            (at.0 + d.0, at.1 + d.1)
        }
        3 => {
            if b.read(1) == 0 {
                let v = b.read(12);
                let s = |x: u32| ((x as i32) << 27) >> 27;
                (at.0 + s((v >> 5) & 0x1f), at.1 + s(v & 0x1f))
            } else {
                let v = b.read(30);
                let s = |x: u32| ((x as i32) << 18) >> 18;
                (at.0 + s((v >> 14) & 0x3fff), at.1 + s(v & 0x3fff))
            }
        }
        _ => at,
    }
}

async fn recv(ws: &mut Ws) -> Downstream {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(10), ws.next())
            .await
            .expect("server message within 10s")
            .expect("socket open")
            .expect("message");
        if let Message::Binary(b) = msg {
            return decode(&b).expect("a v2 message");
        }
    }
}

async fn frame(ws: &mut Ws) -> Frame {
    match recv(ws).await {
        Downstream::Frame(f) => f,
        other => panic!("expected a frame: {other:?}"),
    }
}

async fn connect(port: u16) -> Ws {
    for _ in 0..200 {
        if let Ok((ws, _)) = connect_async(format!("ws://127.0.0.1:{port}")).await {
            return ws;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("kit-server did not start");
}

/// Logs in and enters the world after the welcome; returns the session token and the player id.
async fn enter(
    ws: &mut Ws,
    user: &str,
    identity_token: &str,
    token: &str,
    guest_key: Option<&str>,
) -> (String, u32) {
    ws.send(Message::Binary(
        login(user, identity_token, token, guest_key).into(),
    ))
    .await
    .unwrap();
    let Downstream::LoginResponse {
        success,
        error,
        display_name,
        session_token,
        ..
    } = recv(ws).await
    else {
        panic!("expected a login response");
    };
    assert!(success, "login succeeds: {error:?}");
    assert_eq!(display_name.as_deref(), Some(user), "display name");
    let session = session_token.expect("session token");
    ws.send(Message::Binary(handshake().into())).await.unwrap();
    let burst = frame(ws).await;
    assert!(burst.actors.is_some(), "the entry frame has player info");
    assert!(
        burst
            .inventories
            .iter()
            .any(|d| d.container == kit_protocol::INVENTORY && d.reset),
        "the entry frame has the whole inventory"
    );
    assert!(
        burst
            .events
            .iter()
            .any(|m| matches!(m, ServerMessage::Skills(_))),
        "the entry frame has the skills"
    );
    let id = burst
        .events
        .iter()
        .find_map(|m| match m {
            ServerMessage::Handshake { id, .. } => Some(*id as u32),
            _ => None,
        })
        .expect("handshake ack");
    (session, id)
}

/// Logs out with envelope `seq` and waits for the disconnect, which runs on the next tick.
async fn log_out(ws: &mut Ws, seq: u32) {
    ws.send(Message::Binary(envelope(seq, Intent::Logout).into()))
        .await
        .unwrap();
    loop {
        match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
            Ok(Some(Ok(_))) => {}
            Err(_) => panic!("no close after logout"),
        }
    }
    tokio::time::sleep(Duration::from_millis(1500)).await;
}

fn spawn_tile() -> (i32, i32) {
    let json: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(fixtures().join("sim-walk.json")).unwrap())
            .unwrap();
    let s = &json["rules"]["spawn"];
    (
        s["x"].as_i64().unwrap() as i32,
        s["y"].as_i64().unwrap() as i32,
    )
}

fn start(db: &std::path::Path, port: u16) -> Server {
    start_with(db, port, &[])
}

/// A server with extra env.
fn start_with(db: &std::path::Path, port: u16, env: &[(&str, &str)]) -> Server {
    start_on(db, port, env, &fixtures().join("sim-walk.json"))
}

fn start_on(
    db: &std::path::Path,
    port: u16,
    env: &[(&str, &str)],
    content: &std::path::Path,
) -> Server {
    start_offering(db, port, env, content, Some("password,wallet"))
}

/// A server offering the sign-in methods `sign_in` lists; `None` leaves it to the default.
fn start_offering(
    db: &std::path::Path,
    port: u16,
    env: &[(&str, &str)],
    content: &std::path::Path,
    sign_in: Option<&str>,
) -> Server {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_kit-server"));
    if let Some(methods) = sign_in {
        cmd.args(["--sign-in", methods]);
    }
    // No site configured: the server takes a localhost page's sign-in.
    cmd.env_remove("PLAY_DOMAIN")
        .env_remove("RUNIC_SIGN_IN_HOSTS");
    Server(
        cmd.args([
            "--port",
            &port.to_string(),
            "--host",
            "127.0.0.1",
            "--gamemode",
            "vanilla",
        ])
        .arg("--db")
        .arg(db)
        .arg("--content")
        .arg(content)
        .arg("--collision")
        .arg(fixtures().join("collision"))
        .env_remove("RUNIC_GUESTS")
        .envs(env.iter().copied())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("kit-server starts"),
    )
}

#[tokio::test]
async fn log_in_walk_and_resume() {
    let dir = std::env::temp_dir().join(format!("kit-server-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("game.sqlite");
    let port = free_port();
    let server = start(&db, port);

    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    // A new wallet account signs in without a name and is sent to the naming step.
    ws.send(Message::Binary(
        login("", &identity_token(), "", None).into(),
    ))
    .await
    .unwrap();
    let Downstream::LoginResponse {
        success,
        error_code,
        ..
    } = recv(&mut ws).await
    else {
        panic!("expected a login response");
    };
    assert!(!success);
    assert_eq!(error_code, Some(31), "a new account must choose a name");
    let (token, _) = enter(&mut ws, "Smoke", &identity_token(), "", None).await;
    let spawn = spawn_tile();
    let target = (spawn.0 + 4, spawn.1);
    let walk = Intent::Move {
        x: target.0,
        y: target.1,
        run: None,
    };
    ws.send(Message::Binary(envelope(1, walk).into()))
        .await
        .unwrap();
    let mut at = spawn;
    let mut trail = vec![at];
    let (mut last, mut acked) = (None, false);
    for _ in 0..10 {
        let f = frame(&mut ws).await;
        // Exactly one frame per tick.
        if let Some(t) = last {
            assert_eq!(f.tick, t + 1, "frames tick by tick");
        }
        last = Some(f.tick);
        acked |= f.receipts.iter().any(|r| r.seq == 1 && r.accepted);
        at = local_move(&f.actors.expect("player info").players, at);
        if trail.last() != Some(&at) {
            trail.push(at);
        }
        if at == target {
            break;
        }
    }
    assert!(acked, "the walk envelope has an accepted receipt");
    assert_eq!(at, target, "player-info trail {trail:?}");
    assert!(trail.len() >= 3, "moved over several ticks: {trail:?}");

    // status.json beside the database lists the online player within a few ticks.
    let status_path = dir.join("status.json");
    let mut status = serde_json::Value::Null;
    for _ in 0..20 {
        if let Ok(text) = std::fs::read_to_string(&status_path) {
            status = serde_json::from_str(&text).unwrap();
            if status["online"][0]["key"] == "#1" {
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert_eq!(status["online"][0]["name"], "Smoke", "status: {status}");
    assert_eq!(status["online"][0]["mutedUntil"], serde_json::Value::Null);

    // A dropped connection resumes with the session token, without a new identity token.
    drop(ws);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    let (token, _) = enter(&mut ws, "Smoke", "", &token, None).await;

    // Logout saves and ends the session: its token no longer resumes.
    log_out(&mut ws, 1).await;
    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    ws.send(Message::Binary(login("Smoke", "", &token, None).into()))
        .await
        .unwrap();
    let Downstream::LoginResponse { success, .. } = recv(&mut ws).await else {
        panic!("expected a login response");
    };
    assert!(!success, "a logged out token is refused");

    drop(server);
    let conn = rusqlite::Connection::open(&db).unwrap();
    let save: String = conn
        .query_row(
            "SELECT state_json FROM player_states WHERE account_name = '#1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let save: serde_json::Value = serde_json::from_str(&save).unwrap();
    assert_eq!(save["location"]["x"], target.0);
    let ticks: i64 = conn
        .query_row("SELECT count(*) FROM journal", [], |r| r.get(0))
        .unwrap();
    assert!(ticks > 5, "every tick is journaled");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A second login takes the account over: the first connection is told and closed, its player
/// leaves before the new one enters, and its token cannot kick the new connection back.
#[tokio::test]
async fn a_new_login_replaces_the_old_connection() {
    let dir = std::env::temp_dir().join(format!("kit-server-replace-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let port = free_port();
    let server = start(&dir.join("game.sqlite"), port);
    let key = "r".repeat(43);

    let mut first = connect(port).await;
    assert!(matches!(recv(&mut first).await, Downstream::Welcome { .. }));
    let (old_token, _) = enter(&mut first, "Rex", "", "", Some(&key)).await;

    let mut second = connect(port).await;
    assert!(matches!(
        recv(&mut second).await,
        Downstream::Welcome { .. }
    ));
    enter(&mut second, "Rex", "", "", Some(&key)).await;

    let reason = loop {
        match tokio::time::timeout(Duration::from_secs(10), first.next()).await {
            Ok(Some(Ok(Message::Close(frame)))) => break frame.map(|f| f.reason.to_string()),
            Ok(Some(Ok(_))) => {}
            other => panic!("no close frame: {other:?}"),
        }
    };
    assert_eq!(reason.as_deref(), Some("replaced"));

    let status_path = dir.join("status.json");
    let mut online = usize::MAX;
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Ok(text) = std::fs::read_to_string(&status_path) {
            let status: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            online = status["online"].as_array().map_or(usize::MAX, Vec::len);
            if online == 1 {
                break;
            }
        }
    }
    assert_eq!(online, 1, "one player, not two");

    let mut stale = connect(port).await;
    assert!(matches!(recv(&mut stale).await, Downstream::Welcome { .. }));
    stale
        .send(Message::Binary(login("Rex", "", &old_token, None).into()))
        .await
        .unwrap();
    let Downstream::LoginResponse { success, .. } = recv(&mut stale).await else {
        panic!("expected a login response");
    };
    assert!(!success, "the replaced connection's token is refused");

    drop(server);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A guest names their character and plays with no wallet; a new wallet user signing in with the
/// guest key claims that account, and the spent key no longer reaches it.
#[tokio::test]
async fn guests_play_then_sign_in_to_claim() {
    let dir = std::env::temp_dir().join(format!("kit-server-guest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("game.sqlite");
    let port = free_port();
    let server = start(&db, port);
    let key = "g".repeat(43);

    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    ws.send(Message::Binary(login("", "", "", Some(&key)).into()))
        .await
        .unwrap();
    let Downstream::LoginResponse { error_code, .. } = recv(&mut ws).await else {
        panic!("expected a login response");
    };
    assert_eq!(error_code, Some(31), "a new guest must choose a name");
    enter(&mut ws, "Gus", "", "", Some(&key)).await;
    log_out(&mut ws, 1).await;

    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    enter(&mut ws, "gus", &identity_token(), "", Some(&key)).await;
    log_out(&mut ws, 1).await;

    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    ws.send(Message::Binary(login("", "", "", Some(&key)).into()))
        .await
        .unwrap();
    let Downstream::LoginResponse { error_code, .. } = recv(&mut ws).await else {
        panic!("expected a login response");
    };
    assert_eq!(error_code, Some(31), "the spent key starts a new guest");

    drop(server);
    let conn = rusqlite::Connection::open(&db).unwrap();
    let (did, guest): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT privy_did, guest_key_hash FROM accounts WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(did, Some(sign_in::did(WALLET_KEY)));
    assert_eq!(guest, None);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Sends a login that must be refused with the name prompt; returns the reason shown.
async fn refusal(ws: &mut Ws, msg: Vec<u8>) -> String {
    ws.send(Message::Binary(msg.into())).await.unwrap();
    let Downstream::LoginResponse {
        success,
        error_code,
        error,
        ..
    } = recv(ws).await
    else {
        panic!("expected a login response");
    };
    assert!(!success);
    assert_eq!(error_code, Some(31), "the name prompt again");
    error.unwrap_or_default()
}

/// A new name with a word on the pack's list, or one posing as staff, is refused with the reason
/// and the name prompt again (code 31), for a guest and a wallet account; another name then plays.
#[tokio::test]
async fn a_refused_name_is_explained_and_another_can_be_chosen() {
    let dir = std::env::temp_dir().join(format!("kit-server-words-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mut content: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(fixtures().join("sim-walk.json")).unwrap())
            .unwrap();
    content["files"]["bad-words.json"] = r#"{"words":["*fuck*"],"names":["*admin*"]}"#.into();
    let path = dir.join("content.json");
    std::fs::write(&path, content.to_string()).unwrap();
    let port = free_port();
    let _server = start_on(&dir.join("game.sqlite"), port, &[], &path);
    let key = "w".repeat(43);
    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    let why = refusal(&mut ws, login("FuckFace", "", "", Some(&key))).await;
    assert_eq!(
        why,
        "That name has a word that is not allowed here. Please choose another."
    );
    let why = refusal(&mut ws, login("Adm1n", "", "", Some(&key))).await;
    assert_eq!(
        why,
        "Only the game's staff may use a name like that. Please choose another."
    );
    enter(&mut ws, "Pip", "", "", Some(&key)).await;

    let mut ws = connect(port).await;
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    let why = refusal(&mut ws, login("ThE_AdMiN", &identity_token(), "", None)).await;
    assert!(why.starts_with("Only the game's staff"), "{why}");
    enter(&mut ws, "Smoke", &identity_token(), "", None).await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// One login on a fresh socket; returns (success, error code).
async fn try_login(port: u16, msg: Vec<u8>) -> (bool, Option<i64>) {
    try_login_from(port, None, msg).await
}

/// `try_login` from `ip`, as Caddy names it in `X-Real-IP`.
async fn try_login_from(port: u16, ip: Option<&str>, msg: Vec<u8>) -> (bool, Option<i64>) {
    let (success, error_code, _) = login_reply_from(port, ip, msg).await;
    (success, error_code)
}

/// `try_login_from` with the reason shown.
async fn login_reply_from(
    port: u16,
    ip: Option<&str>,
    msg: Vec<u8>,
) -> (bool, Option<i64>, Option<String>) {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let mut req = format!("ws://127.0.0.1:{port}")
        .into_client_request()
        .unwrap();
    if let Some(ip) = ip {
        req.headers_mut().insert("x-real-ip", ip.parse().unwrap());
    }
    connect(port).await;
    let (mut ws, _) = connect_async(req).await.unwrap();
    assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
    ws.send(Message::Binary(msg.into())).await.unwrap();
    let Downstream::LoginResponse {
        success,
        error_code,
        error,
        ..
    } = recv(&mut ws).await
    else {
        panic!("expected a login response");
    };
    (success, error_code, error)
}

/// A password account is made only when asked for, signs in with its password, and a wrong
/// password reads the same as a name nobody has. Five wrong passwords close the account to
/// passwords for a while, whatever address they come from.
#[tokio::test]
async fn password_accounts_are_made_then_signed_in_to() {
    let dir = std::env::temp_dir().join(format!("kit-server-password-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("game.sqlite");
    let port = free_port();
    let _server = start(&db, port);
    let mut addresses = (1..).map(|n| format!("198.51.100.{n}"));
    let mut from = |msg: Vec<u8>| {
        let ip = addresses.next().unwrap();
        async move { login_reply_from(port, Some(&ip), msg).await }
    };
    let wrong = (
        false,
        Some(wire::LOGIN_INVALID_CREDENTIALS),
        Some("Wrong name or password.".to_string()),
    );

    assert_eq!(
        from(password_login("Pat", "correct horse", false)).await,
        wrong,
        "signing in to a name nobody has makes no account"
    );
    let short = from(password_login("Pat", "short", true)).await;
    assert_eq!(
        short.2.as_deref(),
        Some("A password must be 8 to 128 characters.")
    );
    assert!(from(password_login("Pat", "correct horse", true)).await.0);
    assert_eq!(
        from(password_login("pat", "another horse", true)).await.1,
        Some(wire::LOGIN_NAME_REQUIRED),
        "the name is taken"
    );
    assert_eq!(
        from(login("Pat", &identity_token(), "", None)).await.1,
        Some(wire::LOGIN_NAME_REQUIRED),
        "a wallet cannot take the name either"
    );
    assert!(
        from(password_login(" PAT ", "correct horse", false))
            .await
            .0
    );

    let conn = rusqlite::Connection::open(&db).unwrap();
    let (hash, did): (String, Option<String>) = conn
        .query_row(
            "SELECT password_hash, privy_did FROM accounts WHERE username = 'pat'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(hash.starts_with("$argon2id$"), "{hash}");
    assert_eq!(did, None);

    // The first try above was Pat's first failure; these make five.
    for _ in 0..4 {
        assert_eq!(
            from(password_login("Pat", "wrong horse", false)).await,
            wrong
        );
    }
    for password in ["correct horse", "wrong horse"] {
        assert_eq!(
            from(password_login("Pat", password, false)).await,
            (
                false,
                Some(wire::LOGIN_TOO_MANY_ATTEMPTS),
                Some("Too many wrong passwords. Please wait 15 minutes.".to_string())
            )
        );
    }
    assert_eq!(
        from(password_login("Nobody", "correct horse", false)).await,
        wrong,
        "other names are not held up"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A server offers a password unless told otherwise, and takes only what it offers.
#[tokio::test]
async fn a_server_takes_only_the_sign_ins_it_offers() {
    let dir = std::env::temp_dir().join(format!("kit-server-methods-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let content = fixtures().join("sim-walk.json");
    let off = Some("This game does not take that kind of sign-in.".to_string());
    for (sign_in, password, wallet) in [(None, true, false), (Some("wallet"), false, true)] {
        let db = dir.join(format!("{sign_in:?}.sqlite"));
        let port = free_port();
        let _server = start_offering(&db, port, &[], &content, sign_in);
        let reply = login_reply_from(port, None, password_login("Pat", "correct horse", true));
        let reply = reply.await;
        assert_eq!(reply.0, password, "{sign_in:?}: {reply:?}");
        assert!(password || reply.2 == off, "{reply:?}");
        let reply = login_reply_from(port, None, login("Wal", &identity_token(), "", None)).await;
        assert_eq!(reply.0, wallet, "{sign_in:?}: {reply:?}");
        assert!(wallet || reply.2 == off, "{reply:?}");
        let made: i64 = rusqlite::Connection::open(&db)
            .unwrap()
            .query_row("SELECT count(*) FROM accounts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(made, 1, "only the sign-in on offer made an account");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// `RUNIC_GUESTS=0` refuses guests but not wallets; a sign-in for another site is refused, guests are not.
#[tokio::test]
async fn guest_play_follows_the_server_switches() {
    let dir = std::env::temp_dir().join(format!("kit-server-guests-off-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let key = "g".repeat(43);

    let port = free_port();
    let off = start_with(&dir.join("off.sqlite"), port, &[("RUNIC_GUESTS", " 0 ")]);
    assert_eq!(
        try_login(port, login("Gus", "", "", Some(&key))).await,
        (false, Some(3))
    );
    assert_eq!(
        try_login(port, login("Smoke", &identity_token(), "", None)).await,
        (true, None)
    );
    drop(off);

    let port = free_port();
    let _other_site = start_with(
        &dir.join("guests.sqlite"),
        port,
        &[("RUNIC_SIGN_IN_HOSTS", "play.example.com")],
    );
    assert_eq!(
        try_login(port, login("", "", "", Some(&key))).await,
        (false, Some(31)),
        "a guest reaches the naming step"
    );
    assert_eq!(
        try_login(port, login("", &identity_token(), "", None)).await,
        (false, Some(3)),
        "a sign-in signed for another site is refused"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// Each address makes a few new guests an hour; its existing guests still get in.
#[tokio::test]
async fn new_guests_are_limited_per_address() {
    let dir = std::env::temp_dir().join(format!("kit-server-guest-limit-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let port = free_port();
    let _server = start(&dir.join("game.sqlite"), port);
    connect(port).await;
    for (i, c) in ["a", "b", "c"].iter().enumerate() {
        assert_eq!(
            try_login(
                port,
                login(&format!("Guest{i}"), "", "", Some(&c.repeat(43)))
            )
            .await,
            (true, None)
        );
    }
    assert_eq!(
        try_login(port, login("Guest3", "", "", Some(&"d".repeat(43)))).await,
        (false, Some(9)),
        "the fourth new guest is refused"
    );
    // Another address has its own quota.
    assert_eq!(
        try_login_from(
            port,
            Some("203.0.113.9"),
            login("Elsewhere", "", "", Some(&"e".repeat(43)))
        )
        .await,
        (true, None)
    );
    // The first guest's socket has closed; it comes back on its key.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(
        try_login(port, login("", "", "", Some(&"a".repeat(43)))).await,
        (true, None)
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// New guests sent all at once from many addresses in one IPv6 /64 still make only three.
#[tokio::test]
async fn a_burst_of_new_guests_from_one_network_makes_three() {
    let dir = std::env::temp_dir().join(format!("kit-server-guest-burst-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let port = free_port();
    let _server = start(&dir.join("game.sqlite"), port);
    connect(port).await;
    let results = futures_util::future::join_all((0..8).map(|i| async move {
        let ip = format!("2001:db8:1:2::{}", i + 1);
        let msg = login(&format!("Burst{i}"), "", "", Some(&format!("{i:0>43}")));
        try_login_from(port, Some(&ip), msg).await
    }))
    .await;
    assert_eq!(results.iter().filter(|r| r.0).count(), 3, "{results:?}");
    assert!(results.iter().all(|r| r.0 || r.1 == Some(9)), "{results:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Behind Caddy every socket comes from 127.0.0.1; the login limit counts `X-Real-IP` instead.
#[tokio::test]
async fn logins_are_limited_per_forwarded_address() {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let dir = std::env::temp_dir().join(format!("kit-server-limit-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let port = free_port();
    let _server = start(&dir.join("game.sqlite"), port);
    connect(port).await;
    // One failed login from `ip`; returns the error code.
    let attempt = |ip: &'static str| async move {
        let mut req = format!("ws://127.0.0.1:{port}")
            .into_client_request()
            .unwrap();
        req.headers_mut().insert("x-real-ip", ip.parse().unwrap());
        let (mut ws, _) = connect_async(req).await.unwrap();
        assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
        ws.send(Message::Binary(
            login("Smoke", "not.a.token", "", None).into(),
        ))
        .await
        .unwrap();
        let Downstream::LoginResponse { error_code, .. } = recv(&mut ws).await else {
            panic!("expected a login response");
        };
        error_code
    };
    for _ in 0..5 {
        assert_eq!(attempt("203.0.113.1").await, Some(3));
    }
    assert_eq!(
        attempt("203.0.113.1").await,
        Some(9),
        "the sixth attempt is limited"
    );
    assert_eq!(
        attempt("203.0.113.2").await,
        Some(3),
        "another player still gets in"
    );
}

/// `kit-server operator announce` reaches every player in the world as a game message, from no
/// player.
#[tokio::test]
async fn an_announcement_reaches_everyone_in_the_world() {
    let dir = std::env::temp_dir().join(format!("kit-server-announce-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("game.sqlite");
    let port = free_port();
    let server = start(&db, port);
    let mut players = Vec::new();
    for (name, key) in [("Ann", "a"), ("Bea", "b")] {
        let mut ws = connect(port).await;
        assert!(matches!(recv(&mut ws).await, Downstream::Welcome { .. }));
        enter(&mut ws, name, "", "", Some(&key.repeat(43))).await;
        players.push(ws);
    }
    let text = "The world is restarting for an update in 60 seconds.";
    let queued = Command::new(env!("CARGO_BIN_EXE_kit-server"))
        .args(["operator", "--gamemode", "vanilla", "--db"])
        .arg(&db)
        .args(["announce", text])
        .status()
        .unwrap();
    assert!(queued.success());
    for ws in &mut players {
        let mut heard = None;
        for _ in 0..20 {
            heard = frame(ws).await.chat.into_iter().find_map(|m| match m {
                ServerMessage::Chat {
                    message_type,
                    text: t,
                    from,
                    ..
                } if t == text => Some((message_type, from)),
                _ => None,
            });
            if heard.is_some() {
                break;
            }
        }
        assert_eq!(
            heard,
            Some(("game".into(), None)),
            "a game message, from no player"
        );
    }
    // A plain stop (SIGINT, as systemd sends) warns everyone before closing their sockets.
    let stopped = Command::new("kill")
        .args(["-INT", &server.0.id().to_string()])
        .status()
        .unwrap();
    assert!(stopped.success());
    for ws in &mut players {
        let mut warned = false;
        loop {
            match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
                Ok(Some(Ok(Message::Binary(b)))) => {
                    if let Ok(Downstream::Frame(f)) = decode(&b) {
                        warned |= f.chat.iter().any(|m| {
                            matches!(m, ServerMessage::Chat { text, .. } if text.contains("restarting now"))
                        });
                    }
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break,
                Ok(Some(Ok(_))) => {}
                Err(_) => panic!("no close after SIGINT"),
            }
        }
        assert!(warned, "told before the close");
    }
    drop(server);
    let _ = std::fs::remove_dir_all(&dir);
}
