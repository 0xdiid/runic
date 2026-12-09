//! The WebSocket gateway: accepts connections, sends `welcome`, authenticates `login` off the
//! tick thread, turns the handshake into a world entry and every envelope into a queued
//! input. Nothing here touches the world.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use futures_util::{SinkExt, StreamExt};
use kit_protocol::codec::{decode, encode};
use kit_protocol::wire::{self, CharacterChoice, Downstream, Upstream};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use crate::alert::{Episode, Strikes};
use crate::auth::{
    Accounts, AuthError, Authenticated, Gate, Methods, Owned, SignIn, normalize_account_name,
};
use crate::gate::{Out, RESERVATION, Shared};
use kit_sim::words::NameRefusal;

const MAX_LOGIN_ATTEMPTS: u32 = 5;
const LOGIN_WINDOW: Duration = Duration::from_secs(60);
/// New guest accounts per address (an IPv6 /64 counts as one) per window; a guest costs no
/// identity, so this is what bounds name squatting and ban evasion.
const MAX_NEW_GUESTS: u32 = 3;
const NEW_GUEST_WINDOW: Duration = Duration::from_secs(60 * 60);
/// Wrong passwords per account and per address (an IPv6 /64 counts as one) per window. The
/// account's count is what bounds guessing from many addresses; it also lets anyone hold a name
/// out of password sign-in for the window, which reconnect tokens are not subject to.
const MAX_PASSWORD_FAILS_PER_ACCOUNT: u32 = 5;
const MAX_PASSWORD_FAILS_PER_ADDRESS: u32 = 10;
const PASSWORD_FAIL_WINDOW: Duration = Duration::from_secs(15 * 60);

/// Finds the characters a player (account key, wallets) holds, the one they last played first; a closure so the gateway builds without the
/// `chain` feature. An error means the chain could not be read, not that they hold none.
pub type CharacterLookup = Arc<
    dyn Fn(String, Vec<String>) -> BoxFuture<'static, Result<Vec<Owned>, String>> + Send + Sync,
>;

pub struct Gateway {
    pub shared: Arc<Shared>,
    pub accounts: Arc<Mutex<Accounts>>,
    pub sign_in: SignIn,
    /// The ways of signing in the game offers.
    pub methods: Methods,
    /// Whether guests may play (`RUNIC_GUESTS`, on unless `0`).
    pub guests: bool,
    /// The cache revision clients must match; 0 accepts any.
    pub revision: i64,
    /// Set when characters are on chain (`RUNIC_CHARACTER_TOKEN`).
    pub characters: OnceLock<CharacterLookup>,
    rate: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    /// New guests and new password accounts.
    new_guests: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    /// Password sign-ins that failed or are still being checked, by address and by account.
    password_fails: Mutex<PasswordFails>,
    /// Logins refused because the world is full.
    full: Mutex<Episode>,
    /// New names refused for a listed word, per address.
    bad_names: Mutex<Strikes>,
}

type PasswordFails = (
    HashMap<IpAddr, (u32, Instant)>,
    HashMap<String, (u32, Instant)>,
);

/// How long a login waits for the connection it replaces to leave the world.
const TAKEOVER_TICKS: u32 = 10;

/// The player's address for the login rate limit: the local reverse proxy (Caddy) names it in
/// `X-Real-IP`; any other peer is its own socket address, so a remote client cannot claim one.
fn client_ip(peer: IpAddr, real_ip: Option<IpAddr>) -> IpAddr {
    match real_ip {
        Some(ip) if peer.is_loopback() => ip,
        _ => peer,
    }
}

/// The fields of one `Upstream::Login`.
struct LoginRequest {
    username: String,
    identity_token: String,
    revision: i64,
    session_token: Option<String>,
    guest_key: Option<String>,
    character: Option<u64>,
    password: Option<String>,
    create: bool,
}

/// Which of the characters a player holds this login is for. The choice has to be one they hold
/// now; with one character there is nothing to choose. `Err` holds what to choose from.
fn pick_character(mut held: Vec<Owned>, choice: Option<u64>) -> Result<Option<Owned>, Vec<Owned>> {
    if let Some(i) = held.iter().position(|o| Some(o.token_id) == choice) {
        return Ok(Some(held.swap_remove(i)));
    }
    match held.len() {
        0 | 1 => Ok(held.pop()),
        _ => Err(held),
    }
}

/// `key`'s count in the current fixed window, reset once the window has passed.
fn window_count<K: std::hash::Hash + Eq>(
    counts: &mut HashMap<K, (u32, Instant)>,
    key: K,
    window: Duration,
) -> &mut u32 {
    let now = Instant::now();
    let e = counts.entry(key).or_insert((0, now + window));
    if now >= e.1 {
        *e = (0, now + window);
    }
    &mut e.0
}

/// The address new guests are counted by: an IPv6 /64 is one network, as one is one user.
fn guest_network(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => {
            let s = v6.segments();
            IpAddr::V6([s[0], s[1], s[2], s[3], 0, 0, 0, 0].into())
        }
        v4 => v4,
    }
}

/// The account's other connection is still leaving the world. Authenticating spent the session
/// token the client sent, so the reply carries the fresh one for its retry.
fn still_leaving(session_token: String) -> Vec<u8> {
    encode(&Downstream::LoginResponse {
        success: false,
        error_code: Some(wire::LOGIN_ALREADY_LOGGED_IN),
        error: Some(String::new()),
        display_name: None,
        session_token: Some(session_token),
        characters: Vec::new(),
    })
}

fn login_error(code: i64, error: &str) -> Vec<u8> {
    encode(&Downstream::LoginResponse {
        success: false,
        error_code: Some(code),
        error: Some(error.into()),
        display_name: None,
        session_token: None,
        characters: Vec::new(),
    })
}

impl Gateway {
    pub fn new(
        shared: Arc<Shared>,
        accounts: Accounts,
        sign_in: SignIn,
        methods: Methods,
        guests: bool,
        revision: i64,
    ) -> Arc<Self> {
        Arc::new(Self {
            shared,
            accounts: Arc::new(Mutex::new(accounts)),
            sign_in,
            methods,
            guests,
            revision,
            characters: OnceLock::new(),
            rate: Mutex::new(HashMap::new()),
            new_guests: Mutex::new(HashMap::new()),
            password_fails: Mutex::default(),
            full: Mutex::new(Episode::new(Duration::ZERO, Duration::from_secs(600))),
            bad_names: Mutex::new(Strikes::new(5, Duration::from_secs(600))),
        })
    }

    pub async fn serve(self: Arc<Self>, listener: TcpListener) {
        loop {
            let Ok((stream, addr)) = listener.accept().await else {
                continue;
            };
            let _ = stream.set_nodelay(true);
            tokio::spawn(self.clone().connection(stream, addr));
        }
    }

    /// The newest login wins: the account's other connection is closed, and its player leaves
    /// the world before this login's entry can run (entries drain before disconnects).
    async fn take_over(&self, conn: u64, auth: &crate::auth::Authenticated) {
        let tick = Duration::from_millis(self.shared.tick_ms);
        let mut replaced = false;
        for _ in 0..TAKEOVER_TICKS {
            {
                let mut gate = self.shared.lock();
                let holder = gate.reserved.get(&auth.account).copied();
                let Some(old) = holder.filter(|&h| h != conn && gate.conns.contains_key(&h)) else {
                    break;
                };
                if let Some(c) = gate.conns.get(&old).filter(|c| !c.closed) {
                    let _ = c.tx.send(Out::Close(1008, wire::CLOSE_REPLACED));
                    replaced = true;
                }
                gate.close(old);
            }
            tokio::time::sleep(tick).await;
        }
        if replaced {
            let accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            accounts.keep_only_session(&auth.account, &auth.session_token);
        }
    }

    fn end_sessions(&self, conn: u64) {
        let id = self.shared.lock().conns.get(&conn).map(|c| c.account);
        if let Some(id) = id {
            let accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            accounts.end_sessions(id);
        }
    }

    // The handshake callback's error type is tungstenite's, not ours to shrink.
    #[allow(clippy::result_large_err)]
    async fn connection(self: Arc<Self>, stream: TcpStream, addr: SocketAddr) {
        if self.characters.get().is_some() && crate::metadata::requested(&stream).await {
            return crate::metadata::serve(stream, &self.accounts, &self.shared).await;
        }
        let mut real_ip = None;
        let accepted =
            tokio_tungstenite::accept_hdr_async(stream, |req: &Request, res: Response| {
                real_ip = (req.headers().get("x-real-ip"))
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.trim().parse().ok());
                Ok(res)
            })
            .await;
        let Ok(ws) = accepted else {
            return;
        };
        let ip = client_ip(addr.ip(), real_ip);
        let (mut sink, mut source) = ws.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<Out>();
        let welcome = encode(&Downstream::Welcome {
            tick_ms: self.shared.tick_ms as u32,
            server_time: self.shared.now(),
        });
        let _ = tx.send(Out::Frame(welcome));
        let conn = self.shared.lock().open(tx.clone());
        let me = self.clone();
        let mut writer = tokio::spawn(async move {
            while let Some(out) = rx.recv().await {
                let (code, reason) = match out {
                    Out::Frame(bytes) => {
                        if sink.send(Message::Binary(bytes.into())).await.is_err() {
                            break;
                        }
                        continue;
                    }
                    Out::Logout => {
                        me.end_sessions(conn);
                        (1000, wire::CLOSE_LOGOUT)
                    }
                    Out::Close(code, reason) => (code, reason),
                };
                let frame = CloseFrame {
                    code: CloseCode::from(code),
                    reason: reason.into(),
                };
                let _ = sink.send(Message::Close(Some(frame))).await;
                break;
            }
        });
        // The connection ends when the peer closes or the server sends its close frame.
        loop {
            tokio::select! {
                msg = source.next() => match msg {
                    Some(Ok(Message::Binary(data))) => self.inbound(conn, ip, data.to_vec()),
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                },
                _ = &mut writer => break,
            }
        }
        self.shared.lock().close(conn);
        drop(tx);
        writer.abort();
    }

    /// One message on arrival: `login` authenticates, `handshake` enters the world, an
    /// envelope is queued for its tick (or ignored before the connection has a player). The
    /// envelope is journaled as received.
    fn inbound(self: &Arc<Self>, conn: u64, ip: IpAddr, data: Vec<u8>) {
        match decode::<Upstream>(&data) {
            Ok(Upstream::Login {
                username,
                identity_token,
                revision,
                session_token,
                guest_key,
                character,
                password,
                create,
            }) => {
                let req = LoginRequest {
                    username,
                    identity_token,
                    revision,
                    session_token,
                    guest_key,
                    character,
                    password,
                    create,
                };
                tokio::spawn(self.clone().login(conn, ip, req));
            }
            Ok(Upstream::Handshake { .. }) => {
                let mut gate = self.shared.lock();
                // A second handshake from a connection in the world is ignored.
                let bound = gate.conns.get(&conn).is_some_and(|c| c.player != 0);
                if !bound
                    && !gate.handshake(conn, data)
                    && let Some(c) = gate.conns.get(&conn)
                {
                    let _ = c.tx.send(Out::Close(1008, wire::CLOSE_LOGIN_REQUIRED));
                }
            }
            Ok(Upstream::Envelope(env)) => {
                let tick = self.shared.tick.load(std::sync::atomic::Ordering::SeqCst);
                self.shared
                    .lock()
                    .frame(conn, data, env.target_tick.max(tick + 1), tick);
            }
            Ok(Upstream::Hello { .. }) | Err(_) => {}
        }
    }

    fn rate_limited(&self, ip: IpAddr) -> bool {
        let mut rate = self.rate.lock().unwrap_or_else(|e| e.into_inner());
        let n = window_count(&mut rate, ip, LOGIN_WINDOW);
        *n += 1;
        *n > MAX_LOGIN_ATTEMPTS
    }

    /// Takes one of `ip`'s network's new-guest slots for this window; false when none are left.
    fn take_guest_slot(&self, ip: IpAddr) -> bool {
        let mut made = self.new_guests.lock().unwrap_or_else(|e| e.into_inner());
        let n = window_count(&mut made, guest_network(ip), NEW_GUEST_WINDOW);
        let free = *n < MAX_NEW_GUESTS;
        *n += u32::from(free);
        free
    }

    /// Gives back a slot taken for a login that made no guest.
    fn return_guest_slot(&self, ip: IpAddr) {
        let mut made = self.new_guests.lock().unwrap_or_else(|e| e.into_inner());
        let n = window_count(&mut made, guest_network(ip), NEW_GUEST_WINDOW);
        *n = n.saturating_sub(1);
    }

    /// Counts a password sign-in to `account` from `ip` as failed until `return_password_try`
    /// says it was not; false when either has none left in this window. Counting before the
    /// password is checked keeps simultaneous guesses within the limit.
    fn take_password_try(&self, ip: IpAddr, account: &str) -> bool {
        let mut fails = self
            .password_fails
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (by_address, by_account) = &mut *fails;
        // Names are the client's to choose, so lapsed counts are dropped rather than kept.
        let now = Instant::now();
        by_address.retain(|_, e| now < e.1);
        by_account.retain(|_, e| now < e.1);
        let address = window_count(by_address, guest_network(ip), PASSWORD_FAIL_WINDOW);
        let account = window_count(by_account, account.to_owned(), PASSWORD_FAIL_WINDOW);
        let free =
            *address < MAX_PASSWORD_FAILS_PER_ADDRESS && *account < MAX_PASSWORD_FAILS_PER_ACCOUNT;
        *address += u32::from(free);
        *account += u32::from(free);
        free
    }

    /// Gives back a try whose password was right.
    fn return_password_try(&self, ip: IpAddr, account: &str) {
        let mut fails = self
            .password_fails
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (by_address, by_account) = &mut *fails;
        let address = window_count(by_address, guest_network(ip), PASSWORD_FAIL_WINDOW);
        *address = address.saturating_sub(1);
        let account = window_count(by_account, account.to_owned(), PASSWORD_FAIL_WINDOW);
        *account = account.saturating_sub(1);
    }

    /// A password sign-in, or a new password account. Runs on a blocking thread, and argon2 runs
    /// outside the accounts lock so that other logins do not wait on it.
    fn password_login(
        &self,
        ip: IpAddr,
        username: &str,
        password: &str,
        create: bool,
    ) -> Result<Authenticated, AuthError> {
        let accounts = || self.accounts.lock().unwrap_or_else(|e| e.into_inner());
        let account = normalize_account_name(username);
        if create {
            if account.is_none() {
                return Err(AuthError::NameRequired);
            }
            // A password account costs no identity either, so it takes a new-guest slot.
            if !self.take_guest_slot(ip) {
                return Err(AuthError::GuestLimit);
            }
            let made = crate::auth::hash_password(password).and_then(|hash| {
                let mut accounts = accounts();
                accounts.words = self.shared.words();
                accounts.password_register(username, &hash)
            });
            if made.is_err() {
                self.return_guest_slot(ip);
            }
            return made;
        }
        let account = account.ok_or(AuthError::InvalidCredentials)?;
        if !self.take_password_try(ip, &account) {
            return Err(AuthError::PasswordLimit);
        }
        let stored = accounts().password_hash(&account)?;
        if !crate::auth::verify_password(password, stored.as_deref()) {
            return Err(AuthError::InvalidCredentials);
        }
        let auth = accounts().password_sign_in(&account, &stored.unwrap_or_default())?;
        self.return_password_try(ip, &account);
        Ok(auth)
    }

    /// `LoginHandshakeService.handleLoginMessage`, in the same order of checks.
    async fn login(self: Arc<Self>, conn: u64, ip: IpAddr, req: LoginRequest) {
        let LoginRequest {
            username,
            identity_token,
            revision,
            session_token,
            guest_key,
            character,
            password,
            create,
        } = req;
        // A reconnect token resumes whatever the session signed in with.
        let password = password.filter(|_| session_token.is_none());
        let send = |bytes: Vec<u8>| {
            if let Some(c) = self.shared.lock().conns.get(&conn) {
                let _ = c.tx.send(Out::Frame(bytes));
            }
        };
        let attempt = {
            let mut gate = self.shared.lock();
            let Some(c) = gate.conns.get_mut(&conn) else {
                return;
            };
            if c.player != 0 || c.entering {
                return;
            }
            c.attempt += 1;
            let attempt = c.attempt;
            // A new attempt supersedes any earlier reservation.
            gate.release(conn);
            attempt
        };
        if self.revision > 0 && revision != self.revision {
            return send(login_error(
                wire::LOGIN_CLIENT_OUTDATED,
                "Please close the client and reload to update.",
            ));
        }
        if self.rate_limited(ip) {
            return send(login_error(
                wire::LOGIN_TOO_MANY_ATTEMPTS,
                "Login limit exceeded. Please wait a minute.",
            ));
        }
        if self.shared.shutting_down() {
            return send(login_error(
                wire::LOGIN_SERVER_UPDATING,
                "The server is being updated. Please wait.",
            ));
        }
        let max = (self.shared.max_players).load(std::sync::atomic::Ordering::Relaxed);
        let full = self.shared.lock().reserved.len() >= max;
        let episode =
            (self.full.lock().unwrap_or_else(|e| e.into_inner())).update(full, Instant::now());
        match episode {
            Some(true) => crate::alert::post(
                "full",
                4,
                &format!("The world is full ({max} players); logins are being refused."),
            ),
            Some(false) => {
                crate::alert::post("full", 4, "The world has had room again for 10 minutes.")
            }
            None => None,
        };
        if full {
            return send(login_error(
                wire::LOGIN_WORLD_FULL,
                "This world is full. Please use a different world.",
            ));
        }
        let as_guest = password.is_none() && identity_token.is_empty() && guest_key.is_some();
        // The character gate asks what a wallet holds, which a password account cannot answer.
        let takes_password = self.methods.password && self.characters.get().is_none();
        let result = match &session_token {
            Some(_) => Ok(None),
            None if password.is_some() && !takes_password => Err(AuthError::MethodOff),
            None if password.is_some() => Ok(None),
            None if as_guest && !self.guests => Err(AuthError::GuestsOff),
            None if as_guest => Ok(None),
            None if !self.methods.wallet => Err(AuthError::MethodOff),
            None => self.sign_in.verify(&identity_token).map(Some),
        };
        let gate = match (self.characters.get(), &result) {
            (None, _) => Gate::Off,
            (Some(lookup), Ok(Some(user))) => {
                match lookup(user.did.clone(), user.wallets.clone()).await {
                    Ok(held) => match pick_character(held, character) {
                        Ok(owned) => Gate::On(owned),
                        Err(held) => {
                            let characters = {
                                let accounts =
                                    self.accounts.lock().unwrap_or_else(|e| e.into_inner());
                                held.iter()
                                    .map(|o| CharacterChoice {
                                        token_id: o.token_id,
                                        name: accounts.character_name(o.token_id),
                                    })
                                    .collect()
                            };
                            return send(encode(&Downstream::LoginResponse {
                                success: false,
                                error_code: Some(wire::LOGIN_CHARACTER_CHOICE),
                                error: None,
                                display_name: None,
                                session_token: None,
                                characters,
                            }));
                        }
                    },
                    // Never "you hold none": the player would be offered a second purchase.
                    Err(e) => {
                        eprintln!("kit-server: character lookup: {e}");
                        return send(login_error(
                            wire::LOGIN_SERVER_UPDATING,
                            "Sign-in is busy. Please try again shortly.",
                        ));
                    }
                }
            }
            (Some(_), _) => Gate::On(None),
        };
        let me = self.clone();
        let user = username.clone();
        let with_password = password.is_some();
        let result = tokio::task::spawn_blocking(move || {
            if let Some(password) = &password {
                result?;
                return me.password_login(ip, &user, password, create);
            }
            let mut accounts = me.accounts.lock().unwrap_or_else(|e| e.into_inner());
            accounts.words = me.shared.words();
            // A login that may make a guest takes a slot first. Every login holds the accounts
            // lock here, so the check and the count are one step even for concurrent logins.
            let may_make_guest = as_guest
                && session_token.is_none()
                && !guest_key.as_deref().is_some_and(|k| accounts.is_guest(k));
            if may_make_guest && !me.take_guest_slot(ip) {
                return Err(AuthError::GuestLimit);
            }
            let auth = accounts.authenticate_gated(
                &user,
                result?.as_ref(),
                session_token.as_deref(),
                guest_key.as_deref(),
                &gate,
            );
            if may_make_guest && !auth.as_ref().is_ok_and(|a| a.created) {
                me.return_guest_slot(ip);
            }
            auth
        })
        .await
        .unwrap_or(Err(AuthError::InvalidCredentials));
        if let Ok(auth) = &result {
            self.take_over(conn, auth).await;
        }
        let mut gate = self.shared.lock();
        // The socket may have closed or started a newer attempt while hashing.
        let Some(c) = gate.conns.get(&conn) else {
            return;
        };
        if c.closed || c.attempt != attempt {
            return;
        }
        let tx = c.tx.clone();
        let auth = match result {
            Ok(a) => a,
            Err(e) => {
                // An empty text shows the game's own prompt (game.json `login.prompts`).
                let (code, text) = match e {
                    AuthError::NameRequired => (wire::LOGIN_NAME_REQUIRED, ""),
                    AuthError::NameTaken => (
                        wire::LOGIN_NAME_REQUIRED,
                        "That name is taken. Please choose another.",
                    ),
                    AuthError::NameRefused(NameRefusal::Word) => {
                        let mut strikes = self.bad_names.lock().unwrap_or_else(|e| e.into_inner());
                        if strikes.hit(&guest_network(ip).to_string(), Instant::now()) {
                            let text = format!(
                                "Someone tried 5 names with blocked words in 10 minutes, the last \"{}\".",
                                username.trim()
                            );
                            crate::alert::post("words", 6, &text);
                        }
                        (
                            wire::LOGIN_NAME_REQUIRED,
                            "That name has a word that is not allowed here. Please choose another.",
                        )
                    }
                    AuthError::NameRefused(NameRefusal::Staff) => (
                        wire::LOGIN_NAME_REQUIRED,
                        "Only the game's staff may use a name like that. Please choose another.",
                    ),
                    AuthError::GuestsOff => (
                        wire::LOGIN_INVALID_CREDENTIALS,
                        "Guest play is off on this server.",
                    ),
                    AuthError::GuestLimit if with_password => (
                        wire::LOGIN_TOO_MANY_ATTEMPTS,
                        "Too many new accounts from here. Try again in an hour.",
                    ),
                    AuthError::GuestLimit => (
                        wire::LOGIN_TOO_MANY_ATTEMPTS,
                        "Too many new guests from here. Sign in, or try again in an hour.",
                    ),
                    AuthError::MethodOff => (
                        wire::LOGIN_INVALID_CREDENTIALS,
                        "This game does not take that kind of sign-in.",
                    ),
                    AuthError::PasswordLength => (
                        wire::LOGIN_INVALID_CREDENTIALS,
                        "A password must be 8 to 128 characters.",
                    ),
                    AuthError::PasswordLimit => (
                        wire::LOGIN_TOO_MANY_ATTEMPTS,
                        "Too many wrong passwords. Please wait 15 minutes.",
                    ),
                    // The same reply for a wrong password and a name with no password account.
                    AuthError::InvalidCredentials if with_password => {
                        (wire::LOGIN_INVALID_CREDENTIALS, "Wrong name or password.")
                    }
                    AuthError::CharacterRequired => (wire::LOGIN_CHARACTER_REQUIRED, ""),
                    AuthError::InvalidCredentials => (
                        wire::LOGIN_INVALID_CREDENTIALS,
                        "Sign-in failed. Please sign in again.",
                    ),
                    AuthError::Database(e) => {
                        eprintln!("kit-server: login: {e}");
                        (
                            wire::LOGIN_FAILED,
                            "Could not complete login. Please try again.",
                        )
                    }
                };
                let _ = tx.send(Out::Frame(login_error(code, text)));
                return;
            }
        };
        if gate
            .reserved
            .get(&auth.account)
            .is_some_and(|&h| h != conn && gate.conns.contains_key(&h))
        {
            let _ = tx.send(Out::Frame(still_leaving(auth.session_token)));
            return;
        }
        // A sale since authenticating deleted the token. Past this point the reservation exists,
        // so a later sale finds it: the listener takes the gate lock after moving the character.
        if self.characters.get().is_some() {
            let accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            if !accounts.session_live(&auth.account, &auth.session_token) {
                let _ = tx.send(Out::Frame(login_error(wire::LOGIN_CHARACTER_REQUIRED, "")));
                return;
            }
        }
        // The typed spelling when it names this account, else the account name.
        let display = if normalize_account_name(&username).as_ref() == Some(&auth.account) {
            username.trim().to_owned()
        } else {
            auth.account.clone()
        };
        gate.reserved.insert(auth.account.clone(), conn);
        if let Some(c) = gate.conns.get_mut(&conn) {
            c.login = Some((display.clone(), Instant::now() + RESERVATION));
            c.rank = auth.rank;
            c.guest = auth.guest;
            c.account = auth.id;
        }
        let _ = tx.send(Out::Frame(encode(&Downstream::LoginResponse {
            success: true,
            error_code: None,
            error: None,
            display_name: Some(display),
            session_token: Some(auth.session_token),
            characters: Vec::new(),
        })));
        eprintln!(
            "kit-server: login {}{}",
            auth.account,
            if auth.created { " (new account)" } else { "" }
        );
        if auth.created {
            let kind = if auth.guest { "a guest" } else { "signed in" };
            crate::alert::post(
                "new player",
                20,
                &format!("New player {} ({kind}).", auth.account),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_needs_a_choice_only_between_characters_it_holds() {
        let held = |ids: &[u64]| -> Vec<Owned> {
            ids.iter()
                .map(|&token_id| Owned {
                    token_id,
                    owner: "0xa".into(),
                    account: "0xb".into(),
                })
                .collect()
        };
        let id = |r: Result<Option<Owned>, Vec<Owned>>| r.unwrap().map(|o| o.token_id);
        assert_eq!(id(pick_character(held(&[]), None)), None);
        assert_eq!(id(pick_character(held(&[]), Some(1))), None, "not theirs");
        assert_eq!(id(pick_character(held(&[1]), None)), Some(1));
        assert_eq!(
            id(pick_character(held(&[1]), Some(9))),
            Some(1),
            "nothing else to play"
        );
        assert_eq!(id(pick_character(held(&[1, 2]), Some(2))), Some(2));
        assert_eq!(pick_character(held(&[1, 2]), None).unwrap_err().len(), 2);
        assert_eq!(
            pick_character(held(&[1, 2]), Some(9)).unwrap_err().len(),
            2,
            "a character they do not hold asks again"
        );
    }

    #[test]
    fn a_still_leaving_reply_carries_a_token_that_logs_in() {
        let dir = std::env::temp_dir().join(format!("kit-net-leaving-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let a = Accounts::open(&dir.join("game.sqlite")).unwrap();
        let first = a
            .authenticate("Ann", None, None, Some(&"k".repeat(43)))
            .unwrap();
        // The reconnect that finds Ann still leaving spends this token.
        let retry = a
            .authenticate("Ann", None, Some(&first.session_token), None)
            .unwrap();
        let Ok(Downstream::LoginResponse {
            success,
            error_code,
            session_token,
            ..
        }) = decode(&still_leaving(retry.session_token))
        else {
            panic!("a login response");
        };
        assert!(!success);
        assert_eq!(error_code, Some(wire::LOGIN_ALREADY_LOGGED_IN));
        assert!(
            a.authenticate("Ann", None, Some(&first.session_token), None)
                .is_err(),
            "spent"
        );
        let again = a.authenticate("Ann", None, session_token.as_deref(), None);
        assert_eq!(
            again.map(|a| a.account).ok().as_deref(),
            Some("ann"),
            "the reply's token logs in"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wrong_passwords_are_counted_by_account_and_by_address() {
        let dir = std::env::temp_dir().join(format!("kit-net-fails-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let g = Gateway::new(
            Arc::new(Shared::new(0, 0, 600)),
            Accounts::open(&dir.join("game.sqlite")).unwrap(),
            SignIn::new(""),
            Methods::default(),
            true,
            0,
        );
        let ip = |n: u32| IpAddr::from([10, 0, 0, n as u8]);
        // One account from many addresses.
        for n in 0..MAX_PASSWORD_FAILS_PER_ACCOUNT {
            assert!(g.take_password_try(ip(n), "pat"));
        }
        assert!(!g.take_password_try(ip(99), "pat"));
        // A right password gives its try back.
        g.return_password_try(ip(0), "pat");
        assert!(g.take_password_try(ip(99), "pat"));
        // One address against many accounts; a /64 is one address.
        let v6 = |host: u16| IpAddr::from([0x2001, 0xdb8, 0, 0, 0, 0, 0, host]);
        for n in 0..MAX_PASSWORD_FAILS_PER_ADDRESS {
            assert!(g.take_password_try(v6(n as u16), &format!("name{n}")));
        }
        assert!(!g.take_password_try(v6(999), "another"));
        assert!(g.take_password_try(ip(50), "another"));

        // Over the whole login: a wrong password and an unknown name fail alike, and the right
        // password is refused once the account is out of tries.
        let made = g.password_login(ip(60), "Sam", "correct horse", true);
        assert!(made.unwrap().created);
        assert!(
            g.password_login(ip(61), "sam", "correct horse", false)
                .is_ok()
        );
        for n in 0..MAX_PASSWORD_FAILS_PER_ACCOUNT {
            for name in ["Sam", "Nobody"] {
                assert_eq!(
                    g.password_login(ip(70 + n), name, "wrong horse", false)
                        .unwrap_err(),
                    AuthError::InvalidCredentials
                );
            }
        }
        for name in ["Sam", "Nobody"] {
            assert_eq!(
                g.password_login(ip(90), name, "correct horse", false)
                    .unwrap_err(),
                AuthError::PasswordLimit
            );
        }
        // New password accounts share the new-guest limit.
        for n in 1..MAX_NEW_GUESTS {
            let name = format!("Sam{n}");
            assert!(
                g.password_login(ip(60), &name, "correct horse", true)
                    .is_ok()
            );
        }
        assert_eq!(
            g.password_login(ip(60), "Sam9", "correct horse", true)
                .unwrap_err(),
            AuthError::GuestLimit
        );
        assert_eq!(
            g.password_login(ip(62), "Sam", "correct horse", true)
                .unwrap_err(),
            AuthError::NameTaken
        );
        assert!(
            g.take_guest_slot(ip(62)),
            "a refused name gave its slot back"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn new_guests_count_by_ipv6_64() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(
            guest_network(ip("2001:db8:1:2:aaaa::1")),
            guest_network(ip("2001:db8:1:2:ffff:1:2:3"))
        );
        assert_ne!(
            guest_network(ip("2001:db8:1:2::1")),
            guest_network(ip("2001:db8:1:3::1"))
        );
        assert_eq!(guest_network(ip("198.51.100.7")), ip("198.51.100.7"));
    }

    #[test]
    fn only_a_local_proxy_names_the_client() {
        let (local, remote) = (
            "127.0.0.1".parse().unwrap(),
            "198.51.100.7".parse().unwrap(),
        );
        let claimed: IpAddr = "203.0.113.1".parse().unwrap();
        assert_eq!(client_ip(local, Some(claimed)), claimed);
        assert_eq!(client_ip(local, None), local);
        assert_eq!(client_ip(remote, Some(claimed)), remote);
    }
}
