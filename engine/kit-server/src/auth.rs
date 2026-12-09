//! Accounts and session tokens in the gamemode database. Players sign in with a name and password
//! (stored as an argon2id hash) or with a wallet (a signed EIP-4361 message, `SignIn`; the account
//! is bound to the wallet address); a game picks which (`Methods`, docs/SIGN-IN.md). Guests play
//! under a browser-held guest key until a wallet sign-in claims their account
//! (docs/GUEST-PLAY.md). Single-use reconnect tokens and guest keys are stored as base64 SHA-256
//! hashes.

use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use argon2::Argon2;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use kit_protocol::wire;
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};

const SESSION_TOKEN_TTL_MS: i64 = 24 * 60 * 60 * 1000;
/// A password's length in bytes; the upper bound also caps what one login makes argon2 hash.
pub const PASSWORD_MIN_BYTES: usize = 8;
pub const PASSWORD_MAX_BYTES: usize = 128;
const SALT_BYTES: usize = 16;
const UNBOUND_ROWS_CHAIN: u64 = 84532;
const CLEAR_CHARACTERS: &str =
    "back up the database and run `kit-server operator clear-characters` (docs/CONTRACTS.md)";

pub struct Accounts {
    conn: Connection,
    /// The word list a new name is checked against; names already taken are left alone.
    pub words: std::sync::Arc<kit_sim::words::Words>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum AuthError {
    InvalidCredentials,
    /// A new wallet user sent no valid name.
    NameRequired,
    NameTaken,
    /// The name holds a listed word or poses as staff (the pack's `bad-words.json`).
    NameRefused(kit_sim::words::NameRefusal),
    /// The server has guest play switched off (`RUNIC_GUESTS=0`).
    GuestsOff,
    /// This address has made its quota of new guests and password accounts for now.
    GuestLimit,
    /// The game does not offer this way of signing in (`Methods`).
    MethodOff,
    /// A new password is shorter or longer than the server takes.
    PasswordLength,
    /// Too many wrong passwords for this account or from this address for now.
    PasswordLimit,
    /// A signed-in player holds no character, or this account's was sold (docs/CONTRACTS.md).
    CharacterRequired,
    /// The accounts database failed.
    Database(String),
}

impl From<rusqlite::Error> for AuthError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Database(e.to_string())
    }
}

/// A character a wallet holds on chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owned {
    pub token_id: u64,
    /// The holding wallet, lowercase.
    pub owner: String,
    /// The character's token-bound account, lowercase.
    pub account: String,
}

/// Whether wallet sign-ins need a character, and the one the player's wallets hold.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Gate {
    Off,
    On(Option<Owned>),
}

/// A row of the `characters` table, which the Transfer listener fills.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownCharacter {
    pub token_id: u64,
    pub owner: String,
    pub account: Option<String>,
    /// The chain position of the Transfer that gave it to `owner`.
    pub acquired: i64,
    pub checked_ms: i64,
}

/// How far ahead of now a message may say it was issued (clock drift).
const ISSUED_AHEAD_MS: i64 = 5 * 60 * 1000;
/// The longest a sign-in may last; the client asks for 7 days (walletIdentity.ts).
const SIGN_IN_MAX_MS: i64 = 8 * 24 * 60 * 60 * 1000;

/// Verifies wallet sign-ins: an EIP-4361 message the player's wallet signed, sent as base64 JSON
/// `{message, signature}` (apps/client/network/walletIdentity.ts).
pub struct SignIn {
    /// The sites whose messages are taken (`host[:port]`, lowercase); empty takes any localhost.
    hosts: Vec<String>,
}

/// The verified wallet behind a sign-in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct User {
    /// The account key: the wallet address, lowercase. Stored in `accounts.privy_did`, a column
    /// named for the sign-in it first held; rows from then keep a `did:privy:` value until their
    /// character's holder signs in.
    pub did: String,
    /// The address on-chain records use.
    pub wallet: Option<String>,
    /// The wallets whose characters are the player's, lowercase.
    pub wallets: Vec<String>,
}

#[derive(serde::Deserialize)]
struct Token {
    message: String,
    signature: String,
}

impl SignIn {
    pub fn new(hosts: &str) -> Self {
        let hosts = hosts
            .split(',')
            .map(|h| h.trim().to_lowercase())
            .filter(|h| !h.is_empty())
            .collect();
        Self { hosts }
    }

    /// `RUNIC_SIGN_IN_HOSTS` (comma separated), else `PLAY_DOMAIN`, else any localhost.
    pub fn from_env() -> Self {
        let hosts = crate::env_var("RUNIC_SIGN_IN_HOSTS").or_else(|| crate::env_var("PLAY_DOMAIN"));
        Self::new(&hosts.unwrap_or_default())
    }

    /// A message for another site was signed there, for that site: a wallet warns when the
    /// domain is not the page's, so this is what stops a phishing page's signature working here.
    fn allows(&self, domain: &str) -> bool {
        let domain = domain.to_lowercase();
        if !self.hosts.is_empty() {
            return self.hosts.contains(&domain);
        }
        let host = match domain.rsplit_once(':') {
            Some((host, port)) if port.bytes().all(|b| b.is_ascii_digit()) => host,
            _ => &domain,
        };
        matches!(host, "localhost" | "127.0.0.1" | "[::1]")
    }

    pub fn verify(&self, token: &str) -> Result<User, AuthError> {
        self.verify_at(token, now_ms())
    }

    fn verify_at(&self, token: &str, now: i64) -> Result<User, AuthError> {
        let token: Token = STANDARD
            .decode(token)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .ok_or(AuthError::InvalidCredentials)?;
        let m = SignInMessage::parse(&token.message).ok_or(AuthError::InvalidCredentials)?;
        let timely = m.expires > now
            && m.issued <= now + ISSUED_AHEAD_MS
            && m.expires - m.issued <= SIGN_IN_MAX_MS;
        if !self.allows(m.domain) || !timely {
            return Err(AuthError::InvalidCredentials);
        }
        let signer = recover(&token.message, &token.signature)
            .filter(|signer| *signer == m.address.to_lowercase())
            .ok_or(AuthError::InvalidCredentials)?;
        Ok(User {
            did: signer.clone(),
            wallet: Some(signer.clone()),
            wallets: vec![signer],
        })
    }
}

/// The address whose key signed `message` (EIP-191), lowercase.
// ponytail: externally owned accounts only. A contract wallet (ERC-1271, such as a Coinbase Smart
// Wallet or a Safe) has no key to recover; taking those needs an `isValidSignature` call over RPC.
#[cfg(feature = "chain")]
fn recover(message: &str, signature: &str) -> Option<String> {
    let signature: alloy::primitives::Signature = signature.parse().ok()?;
    let signer = signature.recover_address_from_msg(message).ok()?;
    Some(signer.to_string().to_lowercase())
}

#[cfg(not(feature = "chain"))]
fn recover(_: &str, _: &str) -> Option<String> {
    None
}

/// What the server reads from a sign-in message; the signature covers every line of it.
struct SignInMessage<'a> {
    domain: &'a str,
    address: &'a str,
    issued: i64,
    expires: i64,
}

impl<'a> SignInMessage<'a> {
    fn parse(message: &'a str) -> Option<Self> {
        let mut lines = message.lines();
        let domain = lines
            .next()?
            .strip_suffix(" wants you to sign in with your Ethereum account:")?;
        let address = lines.next()?;
        let time = |name: &str| {
            message
                .lines()
                .find_map(|l| l.strip_prefix(name))
                .and_then(iso_ms)
        };
        Some(Self {
            domain,
            address,
            issued: time("Issued At: ")?,
            expires: time("Expiration Time: ")?,
        })
    }
}

/// `2026-11-17T00:00:00.000Z` as epoch milliseconds. UTC `Z` only, which is what the client writes.
fn iso_ms(s: &str) -> Option<i64> {
    let (date, time) = s.strip_suffix('Z')?.split_once('T')?;
    let three = |s: &str, sep: char| -> Option<[i64; 3]> {
        let mut parts = s.splitn(3, sep).map(|p| p.parse::<i64>().ok());
        Some([parts.next()??, parts.next()??, parts.next()??])
    };
    let [y, m, d] = three(date, '-')?;
    let (clock, fraction) = time.split_once('.').unwrap_or((time, "0"));
    let [h, min, sec] = three(clock, ':')?;
    let ms = format!("{fraction:0<3}").get(..3)?.parse::<i64>().ok()?;
    let ranged = (1970..=9999).contains(&y)
        && (1..=12).contains(&m)
        && (1..=31).contains(&d)
        && (0..24).contains(&h)
        && (0..60).contains(&min)
        && (0..61).contains(&sec);
    if !ranged {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let (era, yoe) = (y.div_euclid(400), y.rem_euclid(400));
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some((((days * 24 + h) * 60 + min) * 60 + sec) * 1000 + ms)
}

/// The ways of signing in a game offers besides guest play (game.json `signIn`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Methods {
    pub password: bool,
    pub wallet: bool,
}

impl Default for Methods {
    fn default() -> Self {
        Self {
            password: true,
            wallet: false,
        }
    }
}

impl Methods {
    /// `["password", "wallet"]` in any order; an empty list leaves guest play only.
    pub fn parse<'a>(names: impl IntoIterator<Item = &'a str>) -> Result<Self, String> {
        let mut m = Self {
            password: false,
            wallet: false,
        };
        for name in names {
            match name.trim() {
                "password" => m.password = true,
                "wallet" => m.wallet = true,
                other => {
                    return Err(format!(
                        "unknown sign-in method {other:?} (known: password, wallet)"
                    ));
                }
            }
        }
        Ok(m)
    }
}

/// The argon2id PHC string stored for a new password, under a fresh random salt.
pub fn hash_password(password: &str) -> Result<String, AuthError> {
    if !(PASSWORD_MIN_BYTES..=PASSWORD_MAX_BYTES).contains(&password.len()) {
        return Err(AuthError::PasswordLength);
    }
    Argon2::default()
        .hash_password_with_salt(password.as_bytes(), &random_bytes::<SALT_BYTES>())
        .map(|hash| hash.to_string())
        .map_err(|e| AuthError::Database(format!("password hash: {e}")))
}

/// Whether `password` is the one `stored` was made from. With no stored hash (an unknown name, a
/// wallet account, a guest) it is checked against a throwaway hash and refused, so the reply
/// takes as long as a wrong password's does.
pub fn verify_password(password: &str, stored: Option<&str>) -> bool {
    static THROWAWAY: OnceLock<String> = OnceLock::new();
    if password.len() > PASSWORD_MAX_BYTES {
        return false;
    }
    let hash = stored.map(str::to_owned);
    let hash = hash.as_ref().unwrap_or_else(|| {
        THROWAWAY.get_or_init(|| {
            hash_password(&URL_SAFE_NO_PAD.encode(random_bytes::<32>())).unwrap_or_default()
        })
    });
    let hash: &str = hash;
    let matches = Argon2::default()
        .verify_password(password.as_bytes(), hash)
        .is_ok();
    matches && stored.is_some()
}

/// Who a new account belongs to.
enum Identity<'a> {
    Wallet(&'a User),
    Guest { key_hash: &'a str },
    Password { hash: &'a str },
}

#[derive(Debug)]
pub struct Authenticated {
    /// The login name (`accounts.username`), normalized.
    pub account: String,
    /// The stable account id (`accounts.id`); saves are keyed by it.
    pub id: u64,
    pub rank: kit_sim::Rank,
    /// Neither a wallet nor a password account: playing as a guest.
    pub guest: bool,
    pub created: bool,
    pub session_token: String,
}

/// A valid account name ([`wire::account_name`]), lowercased.
pub fn normalize_account_name(name: &str) -> Option<String> {
    wire::account_name(name).map(str::to_lowercase)
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_millis() as i64
}

fn now_iso() -> String {
    // Operator metadata only; seconds since the epoch is enough.
    format!("{}", now_ms() / 1000)
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0; N];
    getrandom::fill(&mut b).expect("OS randomness");
    b
}

fn hash_token(token: &str) -> String {
    STANDARD.encode(Sha256::digest(token.as_bytes()))
}

/// The stored hash of a well-formed guest key: 32 to 128 base64url characters.
fn guest_key_hash(key: &str) -> Option<String> {
    let ok = (32..=128).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then(|| hash_token(key))
}

impl Accounts {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS accounts (
                username TEXT PRIMARY KEY,
                permission_level TEXT NOT NULL DEFAULT 'player',
                created_at TEXT NOT NULL, id INTEGER, privy_did TEXT, chain_address TEXT,
                guest_key_hash TEXT, character_account TEXT, parked_did TEXT, linked_wallets TEXT,
                character_token_id INTEGER, changed_hands INTEGER NOT NULL DEFAULT 0,
                password_hash TEXT);
             CREATE UNIQUE INDEX IF NOT EXISTS accounts_id ON accounts (id);
             CREATE UNIQUE INDEX IF NOT EXISTS accounts_character_token_id ON accounts (character_token_id);
             CREATE UNIQUE INDEX IF NOT EXISTS accounts_privy_did ON accounts (privy_did);
             CREATE UNIQUE INDEX IF NOT EXISTS accounts_guest_key_hash ON accounts (guest_key_hash);
             CREATE TABLE IF NOT EXISTS session_tokens (
                token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires_at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS characters (
                token_id INTEGER PRIMARY KEY, owner TEXT NOT NULL, account TEXT,
                acquired INTEGER NOT NULL, checked_ms INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS characters_owner ON characters (owner);
             CREATE TABLE IF NOT EXISTS characters_sync (
                id INTEGER PRIMARY KEY CHECK (id = 1), block INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS characters_chain (
                id INTEGER PRIMARY KEY CHECK (id = 1), chain_id INTEGER NOT NULL, token TEXT NOT NULL);",
        )?;
        let has_password = conn
            .prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name = 'password_hash'")?
            .exists([])?;
        if !has_password {
            conn.execute_batch("ALTER TABLE accounts ADD COLUMN password_hash TEXT")?;
        }
        // The saves a character record reads are the world store's.
        crate::store::SqliteStore::create_tables(&conn)?;
        Ok(Self {
            conn,
            words: Default::default(),
        })
    }

    /// The account directory: login name -> save key (`#<id>`).
    pub fn directory(&self) -> rusqlite::Result<std::collections::BTreeMap<String, String>> {
        let mut stmt = self.conn.prepare("SELECT username, id FROM accounts")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                kit_sim::account_store_key(r.get(1)?),
            ))
        })?;
        rows.collect()
    }

    /// Validated saves of `#<id>` accounts carry the display name; a renamed one moves its
    /// login name with it.
    pub fn sync_names(&self, saves: &[(&str, &serde_json::Value)]) -> rusqlite::Result<()> {
        for (key, save) in saves {
            let (Some(id), Some(name)) = (
                key.strip_prefix('#').and_then(|i| i.parse::<u64>().ok()),
                save["name"].as_str().and_then(normalize_account_name),
            ) else {
                continue;
            };
            self.conn.execute(
                "UPDATE accounts SET username = ?1 WHERE id = ?2 AND username != ?1",
                (&name, id),
            )?;
        }
        Ok(())
    }

    fn id(&self, account: &str) -> rusqlite::Result<Option<u64>> {
        self.conn
            .query_row(
                "SELECT id FROM accounts WHERE username = ?1",
                [account],
                |r| r.get(0),
            )
            .optional()
    }

    /// The account for a login (order in docs/GUEST-PLAY.md), then a fresh token for the next
    /// reconnect:
    /// - a reconnect token resumes `username`;
    /// - a verified wallet user gets their account (`wallet_account`);
    /// - otherwise `guest_key` names a guest (`guest_account`).
    pub fn authenticate(
        &self,
        username: &str,
        user: Option<&User>,
        session_token: Option<&str>,
        guest_key: Option<&str>,
    ) -> Result<Authenticated, AuthError> {
        self.authenticate_gated(username, user, session_token, guest_key, &Gate::Off)
    }

    /// `authenticate` when characters are on chain: a wallet user gets the account of the
    /// character they hold (`character_account`), and nothing changes until they hold one. A sale
    /// deletes reconnect tokens, so a reconnect needs no chain read.
    pub fn authenticate_gated(
        &self,
        username: &str,
        user: Option<&User>,
        session_token: Option<&str>,
        guest_key: Option<&str>,
        gate: &Gate,
    ) -> Result<Authenticated, AuthError> {
        if let Some(token) = session_token {
            let account = normalize_account_name(username).ok_or(AuthError::InvalidCredentials)?;
            self.consume_token(&account, token)?;
            if *gate != Gate::Off && self.lacks_character(&account)? {
                return Err(AuthError::CharacterRequired);
            }
            return self.signed_in(account, false);
        }
        // A malformed key is no key: ignored beside a wallet user, refused alone.
        let guest = guest_key.and_then(guest_key_hash);
        let (account, created) = match (user, gate) {
            (Some(user), Gate::Off) => self.wallet_account(username, user, guest.as_deref())?,
            (Some(_), Gate::On(None)) => return Err(AuthError::CharacterRequired),
            (Some(user), Gate::On(Some(owned))) => {
                self.character_account(username, user, guest.as_deref(), owned)?
            }
            (None, _) => {
                self.guest_account(username, &guest.ok_or(AuthError::InvalidCredentials)?)?
            }
        };
        self.signed_in(account, created)
    }

    /// A fresh reconnect token for `account`, and what the gateway needs to know of it.
    fn signed_in(&self, account: String, created: bool) -> Result<Authenticated, AuthError> {
        Ok(Authenticated {
            session_token: self.issue_token(&account)?,
            rank: self.rank(&account),
            guest: self.is_guest_account(&account)?,
            id: self.id(&account)?.ok_or(AuthError::InvalidCredentials)?,
            account,
            created,
        })
    }

    /// The stored password hash of `username`'s account; none for an unknown name, a wallet
    /// account or a guest.
    pub fn password_hash(&self, username: &str) -> Result<Option<String>, AuthError> {
        let Some(account) = normalize_account_name(username) else {
            return Ok(None);
        };
        let hash = self.conn.query_row(
            "SELECT password_hash FROM accounts WHERE username = ?1",
            [account],
            |r| r.get(0),
        );
        Ok(hash.optional()?.flatten())
    }

    /// Signs in to the password account `username`. `hash` is the stored hash the caller checked
    /// the password against (`verify_password`); it is matched again here because that check
    /// runs outside the accounts lock.
    pub fn password_sign_in(&self, username: &str, hash: &str) -> Result<Authenticated, AuthError> {
        let account = normalize_account_name(username).ok_or(AuthError::InvalidCredentials)?;
        let current = self.exists(
            "SELECT 1 FROM accounts WHERE username = ?1 AND password_hash = ?2",
            (&account, hash),
        )?;
        if !current {
            return Err(AuthError::InvalidCredentials);
        }
        self.signed_in(account, false)
    }

    /// A new password account named `username`, storing `hash` (`hash_password`).
    pub fn password_register(
        &self,
        username: &str,
        hash: &str,
    ) -> Result<Authenticated, AuthError> {
        let account = self.register(username, Identity::Password { hash })?;
        self.signed_in(account, true)
    }

    /// A wallet user's bound account; else the guest account `guest` names, claimed; else a new
    /// account named `username`. True when created.
    fn wallet_account(
        &self,
        username: &str,
        user: &User,
        guest: Option<&str>,
    ) -> Result<(String, bool), AuthError> {
        if let Some(account) = self.bound(&user.did)? {
            if let Some(wallet) = &user.wallet {
                // The first address sticks; on-chain records are keyed by it.
                self.conn.execute(
                    "UPDATE accounts SET chain_address = ?1
                     WHERE username = ?2 AND chain_address IS NULL",
                    (wallet, &account),
                )?;
            }
            return Ok((account, false));
        }
        if let Some(account) = guest.map(|h| self.guest(h)).transpose()?.flatten() {
            self.claim(&account, user)?;
            return Ok((account, false));
        }
        Ok((self.register(username, Identity::Wallet(user))?, true))
    }

    /// The account of the character `owned`: the one already holding it (a bought character
    /// comes with its save), else the user's account with no character, else the guest `guest`
    /// names, else a new account. True when created. Refused if the listener has since seen the
    /// character move, so a login racing a sale cannot take it back.
    fn character_account(
        &self,
        username: &str,
        user: &User,
        guest: Option<&str>,
        owned: &Owned,
    ) -> Result<(String, bool), AuthError> {
        if !self.holds(owned)? {
            return Err(AuthError::CharacterRequired);
        }
        let waiting = self.waiting_account(&user.did)?;
        let (account, created) = match (self.holder(owned.token_id)?, waiting) {
            (Some(a), _) | (None, Some(a)) => (a, false),
            (None, None) => match guest.map(|h| self.guest(h)).transpose()?.flatten() {
                Some(a) => (a, false),
                None => {
                    normalize_account_name(username).ok_or(AuthError::NameRequired)?;
                    // The user's other character keeps its account; a wallet names one at a time.
                    self.conn
                        .execute(
                            "UPDATE accounts SET privy_did = NULL WHERE privy_did = ?1",
                            [&user.did],
                        )
                        .map_err(|_| AuthError::InvalidCredentials)?;
                    (self.register(username, Identity::Wallet(user))?, true)
                }
            },
        };
        self.bind_character(&account, user, owned)
            .map_err(|_| AuthError::InvalidCredentials)?;
        Ok((account, created))
    }

    /// Makes `account` the user's and `owned`'s. When it changes hands, reconnect tokens end. An
    /// account of theirs with no character is parked, not lost: their next mint goes to it.
    fn bind_character(&self, account: &str, user: &User, owned: &Owned) -> rusqlite::Result<()> {
        let wallets = serde_json::to_string(&user.wallets).unwrap_or_default();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM session_tokens WHERE username = ?1 AND ?1 NOT IN
             (SELECT username FROM accounts WHERE privy_did = ?2)",
            (account, &user.did),
        )?;
        tx.execute(
            "UPDATE accounts SET parked_did = CASE WHEN character_token_id IS NULL
             THEN privy_did ELSE parked_did END, privy_did = NULL
             WHERE privy_did = ?1 AND username != ?2",
            (&user.did, account),
        )?;
        tx.execute(
            "UPDATE accounts SET privy_did = ?1, chain_address = ?2, guest_key_hash = NULL,
             parked_did = NULL, linked_wallets = ?3, character_token_id = ?4,
             character_account = ?5 WHERE username = ?6",
            (
                &user.did,
                &owned.owner,
                wallets,
                owned.token_id,
                &owned.account,
                account,
            ),
        )?;
        tx.commit()
    }

    /// The listener's table still says this wallet holds this character.
    fn holds(&self, owned: &Owned) -> rusqlite::Result<bool> {
        self.exists(
            "SELECT 1 FROM characters WHERE token_id = ?1 AND owner = ?2",
            (owned.token_id, &owned.owner),
        )
    }

    fn exists(&self, sql: &str, params: impl rusqlite::Params) -> rusqlite::Result<bool> {
        let row = self.conn.query_row(sql, params, |_| Ok(())).optional()?;
        Ok(row.is_some())
    }

    /// The user's account with no character, bound or parked.
    fn waiting_account(&self, did: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT username FROM accounts WHERE character_token_id IS NULL
                 AND (privy_did = ?1 OR parked_did = ?1)
                 ORDER BY privy_did IS NULL LIMIT 1",
                [did],
                |r| r.get(0),
            )
            .optional()
    }

    /// A token the listener knows: its account's saved name and the tick its ban lasts until.
    /// Nothing about who owns it. `None` for a token that does not exist.
    pub fn character_record(&self, token_id: u64) -> Result<Option<CharacterRecord>, String> {
        let known = self
            .exists("SELECT 1 FROM characters WHERE token_id = ?1", [token_id])
            .map_err(|e| e.to_string())?;
        if !known {
            return Ok(None);
        }
        let row: Option<(String, u64)> = self
            .conn
            .query_row(
                "SELECT username, id FROM accounts WHERE character_token_id = ?1",
                [token_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((username, id)) = row else {
            return Ok(Some((None, None, None)));
        };
        let key = kit_sim::account_store_key(id);
        let Some(save) =
            crate::store::SqliteStore::read_save(&self.conn, &key).map_err(|e| e.to_string())?
        else {
            return Ok(Some((Some(username), None, None)));
        };
        let name = kit_sim::save::name(&save).unwrap_or(&username).to_owned();
        Ok(Some((
            Some(name),
            kit_sim::save::banned_until(&save),
            kit_sim::save::equipped(&save, 0),
        )))
    }

    /// The name of the account holding a character, if anyone has played it. A database error
    /// shows no name.
    pub fn character_name(&self, token_id: u64) -> Option<String> {
        self.holder(token_id).ok().flatten()
    }

    /// The character the user's account holds, listed first when they choose.
    pub fn bound_token(&self, did: &str) -> Result<Option<u64>, String> {
        let token: Option<Option<u64>> = self
            .conn
            .query_row(
                "SELECT character_token_id FROM accounts WHERE privy_did = ?1",
                [did],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(token.flatten())
    }

    /// A login's reconnect token still stands: a sale between authenticating and reserving the
    /// account deleted it. A database error reads as ended.
    pub fn session_live(&self, account: &str, token: &str) -> bool {
        self.exists(
            "SELECT 1 FROM session_tokens WHERE token_hash = ?1 AND username = ?2",
            (hash_token(token), account),
        )
        .unwrap_or(false)
    }

    /// The account holding a character, by token id.
    fn holder(&self, token_id: u64) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT username FROM accounts WHERE character_token_id = ?1",
                [token_id],
                |r| r.get(0),
            )
            .optional()
    }

    #[cfg(test)]
    fn token_of(&self, account: &str) -> Option<u64> {
        self.conn
            .query_row(
                "SELECT character_token_id FROM accounts WHERE username = ?1",
                [account],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
            .flatten()
    }

    /// An account with no wallet: a guest.
    fn is_guest_account(&self, account: &str) -> rusqlite::Result<bool> {
        self.exists(
            "SELECT 1 FROM accounts WHERE username = ?1 AND privy_did IS NULL
             AND password_hash IS NULL",
            [account],
        )
    }

    /// A signed-in account with no character; guests play without one.
    fn lacks_character(&self, account: &str) -> rusqlite::Result<bool> {
        self.exists(
            "SELECT 1 FROM accounts WHERE username = ?1 AND character_token_id IS NULL
             AND (privy_did IS NOT NULL OR password_hash IS NOT NULL)",
            [account],
        )
    }

    /// A character moved. To another of the holder's own wallets, nothing else changes. To anyone
    /// else, the account stays with the token and waits for the new owner's next login: the old
    /// owner's claim, reconnect tokens and rank end. The account name then, so its session can end.
    pub fn character_moved(&self, token_id: u64, to: &str) -> rusqlite::Result<Option<String>> {
        let row: Option<(String, Option<String>, Option<String>)> = self
            .conn
            .query_row(
                "SELECT username, chain_address, linked_wallets FROM accounts
                 WHERE character_token_id = ?1",
                [token_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((account, holder, linked)) = row else {
            return Ok(None);
        };
        let linked: Vec<String> = linked
            .and_then(|l| serde_json::from_str(&l).ok())
            .unwrap_or_default();
        let theirs = holder.is_some_and(|h| h.eq_ignore_ascii_case(to))
            || linked.iter().any(|w| w.eq_ignore_ascii_case(to));
        if theirs {
            self.conn.execute(
                "UPDATE accounts SET chain_address = ?1 WHERE username = ?2",
                (to, &account),
            )?;
            return Ok(None);
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE accounts SET privy_did = NULL, chain_address = NULL, linked_wallets = NULL,
             permission_level = 'player', changed_hands = 1 WHERE username = ?1",
            [&account],
        )?;
        tx.execute("DELETE FROM session_tokens WHERE username = ?1", [&account])?;
        tx.commit()?;
        Ok(Some(account))
    }

    /// The characters `wallets` hold as far as the listener knows, most recently acquired first.
    pub fn known_characters(&self, wallets: &[String]) -> rusqlite::Result<Vec<KnownCharacter>> {
        let mut stmt = self.conn.prepare(
            "SELECT token_id, owner, account, acquired, checked_ms FROM characters
             WHERE owner IN (SELECT value FROM json_each(?1)) ORDER BY acquired DESC",
        )?;
        let wallets = serde_json::to_string(wallets).unwrap_or_default();
        let rows = stmt.query_map([wallets], |r| {
            Ok(KnownCharacter {
                token_id: r.get(0)?,
                owner: r.get(1)?,
                account: r.get(2)?,
                acquired: r.get(3)?,
                checked_ms: r.get(4)?,
            })
        })?;
        rows.collect()
    }

    /// A Transfer log: `to` holds the character from position `acquired` in the chain.
    pub fn character_transferred(
        &self,
        token_id: u64,
        to: &str,
        acquired: i64,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO characters (token_id, owner, acquired, checked_ms) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (token_id) DO UPDATE SET owner = ?2, acquired = ?3, checked_ms = ?4",
            (token_id, to, acquired, now_ms()),
        )?;
        Ok(())
    }

    /// A fresh `ownerOf` read, begun when the row stood at `acquired`. False, and no change, if a
    /// Transfer has landed since: the read may predate it.
    pub fn character_checked(
        &self,
        token_id: u64,
        owner: &str,
        account: &str,
        acquired: i64,
    ) -> rusqlite::Result<bool> {
        let changed = self.conn.execute(
            "UPDATE characters SET owner = ?2, account = ?3, checked_ms = ?4
             WHERE token_id = ?1 AND acquired = ?5",
            (token_id, owner, account, now_ms(), acquired),
        )?;
        Ok(changed == 1)
    }

    /// The chain says this token does not exist (a reorg undid its mint).
    pub fn character_forgotten(&self, token_id: u64) -> rusqlite::Result<()> {
        self.conn
            .execute("DELETE FROM characters WHERE token_id = ?1", [token_id])?;
        Ok(())
    }

    /// The last block the Transfer listener has read.
    pub fn characters_synced(&self) -> rusqlite::Result<Option<u64>> {
        self.conn
            .query_row("SELECT block FROM characters_sync", [], |r| r.get(0))
            .optional()
    }

    /// Ties this database's character rows to one chain and token. Token ids restart at 1 on every
    /// deployment, so rows from another would read a new mint as a sale and hand over that save.
    pub fn bind_characters(&self, chain_id: u64, token: &str) -> Result<(), String> {
        let sql = |e: rusqlite::Error| e.to_string();
        let bound: Option<(u64, String)> = self
            .conn
            .query_row("SELECT chain_id, token FROM characters_chain", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(sql)?;
        match bound {
            Some((c, t)) if c == chain_id && t == token => return Ok(()),
            Some((c, t)) => {
                return Err(format!(
                    "this database's characters are token {t} on chain {c}, not {token} on chain {chain_id}; {CLEAR_CHARACTERS}"
                ));
            }
            None => {}
        }
        let rows: i64 = self
            .conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM characters) + (SELECT COUNT(*) FROM characters_sync)
                 + (SELECT COUNT(*) FROM accounts WHERE character_token_id IS NOT NULL)",
                [],
                |r| r.get(0),
            )
            .map_err(sql)?;
        // Rows from before this binding can only be Base Sepolia's: nothing else ever ran.
        if rows > 0 && chain_id != UNBOUND_ROWS_CHAIN {
            return Err(format!(
                "this database has character rows from chain {UNBOUND_ROWS_CHAIN}, not {chain_id}; {CLEAR_CHARACTERS}"
            ));
        }
        self.conn
            .execute(
                "INSERT INTO characters_chain (id, chain_id, token) VALUES (1, ?1, ?2)",
                (chain_id, token),
            )
            .map_err(sql)?;
        Ok(())
    }

    /// Forgets every character and its chain. Accounts and saves stay, waiting for their player's
    /// next mint; their reconnect tokens go, so nobody plays on without one.
    pub fn clear_characters(&self) -> rusqlite::Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM session_tokens WHERE username IN
             (SELECT username FROM accounts WHERE character_token_id IS NOT NULL)",
            [],
        )?;
        let accounts = tx.execute(
            "UPDATE accounts SET character_token_id = NULL, character_account = NULL
             WHERE character_token_id IS NOT NULL",
            [],
        )?;
        tx.execute_batch(
            "DELETE FROM characters; DELETE FROM characters_sync; DELETE FROM characters_chain;",
        )?;
        tx.commit()?;
        Ok(accounts)
    }

    pub fn set_characters_synced(&self, block: u64) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO characters_sync (id, block) VALUES (1, ?1)
             ON CONFLICT (id) DO UPDATE SET block = ?1",
            [block],
        )?;
        Ok(())
    }

    /// The guest account a key hash names, else a new guest named `username`. True when created.
    fn guest_account(&self, username: &str, hash: &str) -> Result<(String, bool), AuthError> {
        match self.guest(hash)? {
            Some(account) => Ok((account, false)),
            None => Ok((
                self.register(username, Identity::Guest { key_hash: hash })?,
                true,
            )),
        }
    }

    /// Whether a guest key names a guest account (a well-formed key that is not yet claimed).
    pub fn is_guest(&self, key: &str) -> bool {
        guest_key_hash(key).is_some_and(|h| matches!(self.guest(&h), Ok(Some(_))))
    }

    /// `getPlayerPermission`: the env lists (signed-in accounts only, so a guest cannot take a
    /// listed name's rank, and never one sold to its holder), then `accounts.permission_level`.
    pub fn rank(&self, account: &str) -> kit_sim::Rank {
        self.rank_with(account, |var| std::env::var(var).unwrap_or_default())
    }

    /// `rank` with the staff lists read through `listed`.
    fn rank_with(&self, account: &str, listed: impl Fn(&str) -> String) -> kit_sim::Rank {
        use kit_sim::Rank;
        let staff = [
            ("DEVELOPER_USERNAMES", Rank::Developer),
            ("ADMIN_USERNAMES", Rank::Admin),
            ("MODERATOR_USERNAMES", Rank::Moderator),
        ]
        .into_iter()
        .find(|(var, _)| {
            listed(var)
                .split(',')
                .any(|n| n.trim().to_lowercase() == account)
        });
        if let Some((_, rank)) = staff
            && self
                .conn
                .query_row(
                    "SELECT 1 FROM accounts WHERE username = ?1 AND changed_hands = 0
                     AND (privy_did IS NOT NULL OR password_hash IS NOT NULL)",
                    [account],
                    |_| Ok(()),
                )
                .is_ok()
        {
            return rank;
        }
        self.conn
            .query_row(
                "SELECT permission_level FROM accounts WHERE username = ?1",
                [account],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|r| Rank::parse(&r))
            .unwrap_or_default()
    }

    /// Stores `account`'s rank, read at its next login.
    pub fn set_rank(&self, account: &str, rank: kit_sim::Rank) -> Result<(), String> {
        let changed = (self.conn)
            .execute(
                "UPDATE accounts SET permission_level = ?1 WHERE username = ?2",
                [rank.as_str(), account],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("no account {account}"));
        }
        Ok(())
    }

    /// The account bound to a wallet.
    fn bound(&self, did: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT username FROM accounts WHERE privy_did = ?1",
                [did],
                |r| r.get(0),
            )
            .optional()
    }

    /// The unclaimed guest account a guest key hash names.
    fn guest(&self, hash: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT username FROM accounts WHERE guest_key_hash = ?1",
                [hash],
                |r| r.get(0),
            )
            .optional()
    }

    /// Binds a guest account to a wallet user. Its guest key and every reconnect token issued to
    /// the guest stop working, so nothing taken from the guest's device reaches the account.
    fn claim(&self, account: &str, user: &User) -> Result<(), AuthError> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|_| AuthError::InvalidCredentials)?;
        tx.execute(
            "UPDATE accounts SET privy_did = ?1, chain_address = ?2, guest_key_hash = NULL
             WHERE username = ?3",
            (&user.did, &user.wallet, account),
        )
        .and_then(|_| tx.execute("DELETE FROM session_tokens WHERE username = ?1", [account]))
        .and_then(|_| tx.commit())
        .map_err(|_| AuthError::InvalidCredentials)
    }

    /// A new account under `username` once normalized, unless that name is taken.
    fn register(&self, username: &str, identity: Identity) -> Result<String, AuthError> {
        let account = normalize_account_name(username).ok_or(AuthError::NameRequired)?;
        if let Some(why) = self.words.refuse_name(username) {
            return Err(AuthError::NameRefused(why));
        }
        if self.id(&account)?.is_some() {
            return Err(AuthError::NameTaken);
        }
        self.conn
            .execute(
                "INSERT INTO accounts (username, created_at, privy_did, chain_address, guest_key_hash, password_hash, id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT COALESCE(MAX(id), 0) + 1 FROM accounts))",
                match identity {
                    Identity::Wallet(u) => (&account, now_iso(), Some(&u.did), u.wallet.as_ref(), None, None),
                    Identity::Guest { key_hash } => (&account, now_iso(), None, None, Some(key_hash), None),
                    Identity::Password { hash } => (&account, now_iso(), None, None, None, Some(hash)),
                },
            )
            .map_err(|e| match e.sqlite_error_code() {
                Some(rusqlite::ErrorCode::ConstraintViolation) => AuthError::NameTaken,
                _ => e.into(),
            })?;
        Ok(account)
    }

    /// Logged out: no token of this account resumes.
    pub fn end_sessions(&self, id: u64) {
        if let Err(e) = self.conn.execute(
            "DELETE FROM session_tokens WHERE username IN (SELECT username FROM accounts WHERE id = ?1)",
            [id as i64],
        ) {
            eprintln!("kit-server: ending sessions of account {id}: {e}");
        }
    }

    /// Replaced by a newer login: the old connection's token must not resume and kick it back.
    pub fn keep_only_session(&self, account: &str, token: &str) {
        if let Err(e) = self.conn.execute(
            "DELETE FROM session_tokens WHERE username = ?1 AND token_hash != ?2",
            (account, hash_token(token)),
        ) {
            eprintln!("kit-server: ending replaced sessions of {account}: {e}");
        }
    }

    /// `issueSessionToken`: 32 random bytes, base64url; only the hash is stored.
    fn issue_token(&self, account: &str) -> rusqlite::Result<String> {
        let token = URL_SAFE_NO_PAD.encode(random_bytes::<32>());
        let now = now_ms();
        self.conn
            .execute("DELETE FROM session_tokens WHERE expires_at <= ?1", [now])?;
        self.conn.execute(
            "INSERT INTO session_tokens (token_hash, username, expires_at) VALUES (?1, ?2, ?3)",
            (hash_token(&token), account, now + SESSION_TOKEN_TTL_MS),
        )?;
        Ok(token)
    }

    /// `consumeSessionToken`: deleted whether or not it is still valid.
    fn consume_token(&self, account: &str, token: &str) -> Result<(), AuthError> {
        let hash = hash_token(token);
        let row: Option<(String, i64)> = self
            .conn
            .query_row(
                "SELECT username, expires_at FROM session_tokens WHERE token_hash = ?1",
                [&hash],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| AuthError::InvalidCredentials)?;
        let (user, expires) = row.ok_or(AuthError::InvalidCredentials)?;
        self.conn
            .execute("DELETE FROM session_tokens WHERE token_hash = ?1", [&hash])?;
        if user != account || expires <= now_ms() {
            return Err(AuthError::InvalidCredentials);
        }
        Ok(())
    }
}

/// A character's name, the tick its ban ends and the item in its first equipment slot.
pub type CharacterRecord = (Option<String>, Option<u64>, Option<u64>);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_normalize_like_the_client() {
        assert_eq!(normalize_account_name(" Alice "), Some("alice".into()));
        assert_eq!(normalize_account_name("a b_c-1"), Some("a b_c-1".into()));
        assert_eq!(normalize_account_name("a  b"), Some("a  b".into()));
        assert_eq!(normalize_account_name("thirteenchars"), None);
        assert_eq!(normalize_account_name("bad!"), None);
        assert_eq!(normalize_account_name("  "), None);
    }

    /// A throwaway key (anvil's second account) and its address, lowercase.
    #[cfg(feature = "chain")]
    const KEY: &str = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
    #[cfg(feature = "chain")]
    const SIGNER: &str = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";

    #[cfg(feature = "chain")]
    fn message(domain: &str, address: &str, issued: &str, expires: &str) -> String {
        format!(
            "{domain} wants you to sign in with your Ethereum account:\n{address}\n\n\
             Sign in to play.\n\nURI: https://{domain}\nVersion: 1\nChain ID: 8453\n\
             Nonce: abcdefgh12345678\nIssued At: {issued}\nExpiration Time: {expires}"
        )
    }

    /// The token a client would send for `message`, signed by `KEY`.
    #[cfg(feature = "chain")]
    fn signed(message: &str) -> String {
        use alloy::signers::SignerSync;
        let signer: alloy::signers::local::PrivateKeySigner = KEY.parse().unwrap();
        let signature = signer.sign_message_sync(message.as_bytes()).unwrap();
        STANDARD.encode(
            serde_json::json!({ "message": message, "signature": signature.to_string() })
                .to_string(),
        )
    }

    fn user(did: &str) -> User {
        User {
            did: did.into(),
            wallet: None,
            wallets: Vec::new(),
        }
    }

    #[test]
    fn character_rows_stay_on_their_chain_and_token() {
        const SEPOLIA: u64 = UNBOUND_ROWS_CHAIN;
        const BASE: u64 = 8453;
        let a = Accounts::open(&temp_db("bound-chain")).unwrap();
        a.bind_characters(BASE, "0xaa").unwrap();
        a.bind_characters(BASE, "0xaa").unwrap();
        assert!(a.bind_characters(SEPOLIA, "0xaa").is_err());
        assert!(a.bind_characters(BASE, "0xbb").is_err());

        // Rows from before the binding count as Base Sepolia's, whichever table holds them.
        let a = Accounts::open(&temp_db("unbound-rows")).unwrap();
        a.set_characters_synced(52_504_770).unwrap();
        assert!(a.bind_characters(BASE, "0xaa").is_err());
        a.bind_characters(SEPOLIA, "0xaa").unwrap();
        assert!(a.bind_characters(BASE, "0xaa").is_err());

        // Clearing keeps the account and frees the database for the new chain.
        let alice = user("did:privy:alice");
        a.authenticate("Alice", Some(&alice), None, None).unwrap();
        a.conn
            .execute(
                "UPDATE accounts SET character_token_id = 1 WHERE username = 'alice'",
                [],
            )
            .unwrap();
        a.conn
            .execute(
                "INSERT INTO characters (token_id, owner, acquired, checked_ms) VALUES (1, '0xaa', 1, 1)",
                [],
            )
            .unwrap();
        assert_eq!(a.clear_characters().unwrap(), 1);
        a.bind_characters(BASE, "0xcc").unwrap();
        assert_eq!(a.character_record(1).unwrap().map(|_| ()), None);
        assert_eq!(a.characters_synced().unwrap(), None);
        let back = a.authenticate("", Some(&alice), None, None).unwrap();
        assert_eq!((back.account.as_str(), back.created), ("alice", false));
    }

    fn temp_db(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("kit-auth-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("game.sqlite")
    }

    /// The gate for a wallet holding a character, with the listener's row behind it.
    fn holding(a: &Accounts, id: u64, owner: &str) -> Gate {
        a.character_transferred(id, owner, id as i64).unwrap();
        Gate::On(Some(Owned {
            token_id: id,
            owner: owner.into(),
            account: format!("0xa{id}"),
        }))
    }

    /// An account from before characters, signing in once they are on: its progress waits for
    /// the mint, and someone else's character never binds to it.
    #[test]
    fn a_character_binds_to_the_account_that_was_waiting() {
        let a = Accounts::open(&temp_db("waiting")).unwrap();
        let old = user("did:privy:old");
        a.authenticate("Elder", Some(&old), None, None).unwrap();
        let other = user("did:privy:other");
        let t = a.authenticate("Other", Some(&other), None, None).unwrap();
        assert_eq!(
            a.authenticate_gated("", Some(&old), None, None, &Gate::On(None))
                .unwrap_err(),
            AuthError::CharacterRequired
        );
        let gate = holding(&a, 1, "0xold");
        let got = a
            .authenticate_gated("", Some(&old), None, None, &gate)
            .unwrap();
        assert_eq!((got.account.as_str(), got.created), ("elder", false));
        assert_eq!(a.token_of("elder"), Some(1));
        assert_eq!(
            a.token_of("other"),
            None,
            "a stranger's account is untouched"
        );
        assert_eq!(
            a.bound("did:privy:other").unwrap().as_deref(),
            Some("other")
        );

        // A reconnect token from before the character cannot skip the gate.
        assert_eq!(
            a.authenticate_gated("other", None, Some(&t.session_token), None, &Gate::On(None))
                .unwrap_err(),
            AuthError::CharacterRequired
        );
    }

    #[test]
    fn a_transfer_between_the_holders_own_wallets_changes_nothing() {
        let a = Accounts::open(&temp_db("own-wallets")).unwrap();
        let mut u = user("did:privy:u");
        u.wallets = vec!["0xhot".into(), "0xcold".into()];
        let gate = holding(&a, 1, "0xhot");
        let got = a
            .authenticate_gated("Una", Some(&u), None, None, &gate)
            .unwrap();
        assert_eq!(
            a.character_moved(1, "0xHOT").unwrap(),
            None,
            "any letter case"
        );
        assert_eq!(
            a.character_moved(1, "0xcold").unwrap(),
            None,
            "another linked wallet"
        );
        assert_eq!(a.bound("did:privy:u").unwrap().as_deref(), Some("una"));
        assert!(a.session_live("una", &got.session_token));

        assert_eq!(
            a.character_moved(1, "0xnew").unwrap().as_deref(),
            Some("una")
        );
        assert_eq!(a.bound("did:privy:u").unwrap(), None);
        assert!(!a.session_live("una", &got.session_token));
        assert_eq!(
            a.authenticate_gated("una", None, Some(&got.session_token), None, &Gate::On(None))
                .unwrap_err(),
            AuthError::InvalidCredentials,
            "the sale ended the reconnect token"
        );
    }

    #[test]
    fn staff_rank_does_not_go_with_a_sold_character() {
        let a = Accounts::open(&temp_db("staff-sale")).unwrap();
        let staff = user("did:privy:staff");
        let gate = holding(&a, 1, "0xstaff");
        a.authenticate_gated("Boss", Some(&staff), None, None, &gate)
            .unwrap();
        a.conn
            .execute(
                "UPDATE accounts SET permission_level = 'admin' WHERE username = 'boss'",
                [],
            )
            .unwrap();
        let listed = |var: &str| {
            if var == "ADMIN_USERNAMES" {
                "boss".to_string()
            } else {
                String::new()
            }
        };
        assert_eq!(a.rank_with("boss", listed), kit_sim::Rank::Admin);

        a.character_moved(1, "0xbuyer").unwrap();
        let gate = holding(&a, 1, "0xbuyer");
        let buyer = user("did:privy:buyer");
        let got = a
            .authenticate_gated("", Some(&buyer), None, None, &gate)
            .unwrap();
        assert_eq!(got.account, "boss", "the buyer gets the character");
        assert_eq!(a.rank_with("boss", listed), kit_sim::Rank::default());
    }

    /// A login racing a sale: the ownership it read is stale by the time it binds.
    #[test]
    fn a_stale_owner_cannot_bind_or_overwrite_the_sale() {
        let a = Accounts::open(&temp_db("stale")).unwrap();
        let seller = user("did:privy:seller");
        let gate = holding(&a, 1, "0xseller");
        a.authenticate_gated("Pip", Some(&seller), None, None, &gate)
            .unwrap();
        a.character_transferred(1, "0xbuyer", 2).unwrap();
        a.character_moved(1, "0xbuyer").unwrap();

        assert_eq!(
            a.authenticate_gated("", Some(&seller), None, None, &gate)
                .unwrap_err(),
            AuthError::CharacterRequired
        );
        assert_eq!(a.bound("did:privy:seller").unwrap(), None);

        // An ownerOf read begun before that Transfer changes nothing.
        assert!(!a.character_checked(1, "0xseller", "0xa1", 1).unwrap());
        let known = a.known_characters(&["0xbuyer".to_string()]).unwrap();
        assert_eq!(known.len(), 1, "still the buyer's");
        assert!(a.character_checked(1, "0xbuyer", "0xa1", 2).unwrap());
    }

    /// A used character reaching an account that waits for one parks that account; a later mint
    /// goes back to it, so the progress is not lost.
    #[test]
    fn a_waiting_account_is_parked_and_a_mint_returns_to_it() {
        let a = Accounts::open(&temp_db("parked")).unwrap();
        let seller = user("did:privy:seller");
        let gate = holding(&a, 1, "0xseller");
        a.authenticate_gated("Used", Some(&seller), None, None, &gate)
            .unwrap();
        a.character_moved(1, "0xme").unwrap();

        let me = user("did:privy:me");
        a.authenticate("Elder", Some(&me), None, None).unwrap();
        let gate = holding(&a, 1, "0xme");
        let got = a
            .authenticate_gated("", Some(&me), None, None, &gate)
            .unwrap();
        assert_eq!(got.account, "used");
        assert_eq!(a.bound("did:privy:me").unwrap().as_deref(), Some("used"));

        a.character_moved(1, "0xsomeone").unwrap();
        let gate = holding(&a, 2, "0xme");
        let got = a
            .authenticate_gated("", Some(&me), None, None, &gate)
            .unwrap();
        assert_eq!((got.account.as_str(), got.created), ("elder", false));
        assert_eq!(a.token_of("elder"), Some(2));
    }

    #[test]
    fn sign_in_times_parse() {
        assert_eq!(iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_ms("2026-11-17T00:00:00.000Z"), Some(1794873600000));
        assert_eq!(iso_ms("2024-02-29T23:59:59.25Z"), Some(1709251199250));
        for bad in [
            "",
            "2026-11-17",
            "2026-11-17T00:00:00+01:00",
            "2026-13-01T00:00:00Z",
            "99999999999-01-01T00:00:00Z",
            "2026-11-17T00:00:00.\u{e9}\u{e9}Z",
        ] {
            assert_eq!(iso_ms(bad), None, "{bad}");
        }
    }

    #[test]
    #[cfg(feature = "chain")]
    fn wallet_sign_ins_verify() {
        let now = iso_ms("2026-11-17T12:00:00Z").unwrap();
        let (issued, expires) = ("2026-11-17T00:00:00.000Z", "2026-11-24T00:00:00.000Z");
        let checksummed = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
        let site = SignIn::new("play.example.com, admin.example.com");
        let good = message("play.example.com", checksummed, issued, expires);
        let user = site.verify_at(&signed(&good), now).unwrap();
        assert_eq!(user.did, SIGNER);
        assert_eq!(user.wallet.as_deref(), Some(SIGNER));
        assert_eq!(user.wallets, [SIGNER]);

        let refused = |token: &str, at: i64, why: &str| {
            assert_eq!(
                site.verify_at(token, at),
                Err(AuthError::InvalidCredentials),
                "{why}"
            );
        };
        let day = 24 * 60 * 60 * 1000;
        refused(&signed(&good), now + 7 * day, "lapsed");
        refused(&signed(&good), now - day, "issued in the future");
        refused(
            &signed(&message("evil.example.com", checksummed, issued, expires)),
            now,
            "another site's message",
        );
        refused(
            &signed(&message(
                "play.example.com",
                checksummed,
                issued,
                "2026-12-17T00:00:00.000Z",
            )),
            now,
            "longer than a sign-in may last",
        );
        let other = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
        refused(
            &signed(&message("play.example.com", other, issued, expires)),
            now,
            "signed by another wallet's key",
        );
        // The signature is for `good`; the message beside it names another site.
        let swapped = String::from_utf8(STANDARD.decode(signed(&good)).unwrap())
            .unwrap()
            .replace("play.example.com", "admin.example.com");
        refused(
            &STANDARD.encode(swapped),
            now,
            "a message changed after signing",
        );
        refused("not a token", now, "garbage");
        refused("", now, "empty");

        // With no site configured, only a local page's message is taken.
        let local = SignIn::new("");
        for domain in [
            "localhost:3000",
            "127.0.0.1:3714",
            "[::1]:3000",
            "localhost",
        ] {
            let token = signed(&message(domain, checksummed, issued, expires));
            assert!(local.verify_at(&token, now).is_ok(), "{domain}");
        }
        assert_eq!(
            local.verify_at(&signed(&good), now),
            Err(AuthError::InvalidCredentials)
        );
    }

    /// Guests, wallet accounts and character holders alike: a new name with a listed word or one
    /// posing as staff is refused, then another is taken. Names taken before the list stay.
    #[test]
    fn a_new_name_with_a_bad_word_or_a_staff_name_is_refused() {
        use kit_sim::words::{NameRefusal, Words};
        let mut a = Accounts::open(&temp_db("words")).unwrap();
        let old = user("did:privy:old");
        a.authenticate("Admin", Some(&old), None, None).unwrap();
        a.words = std::sync::Arc::new(
            Words::parse(r#"{"words":["*fuck*","shit*"],"names":["*admin*","mod"]}"#).unwrap(),
        );
        let refused = |r: Result<Authenticated, AuthError>| r.map(|_| ()).unwrap_err();
        let key = "k".repeat(43);
        assert_eq!(
            refused(a.authenticate("FuckFace", None, None, Some(&key))),
            AuthError::NameRefused(NameRefusal::Word)
        );
        assert_eq!(
            refused(a.authenticate("Mod_Bob", None, None, Some(&key))),
            AuthError::NameRefused(NameRefusal::Staff)
        );
        assert!(
            a.authenticate("Pip", None, None, Some(&key))
                .unwrap()
                .created
        );
        let alice = user("did:privy:alice");
        assert_eq!(
            refused(a.authenticate("Adm1n", Some(&alice), None, None)),
            AuthError::NameRefused(NameRefusal::Staff)
        );
        assert!(
            a.authenticate("Alice", Some(&alice), None, None)
                .unwrap()
                .created
        );
        let holder = user("did:privy:holder");
        let gate = holding(&a, 7, "0xholder");
        assert_eq!(
            refused(a.authenticate_gated("Sh1tty", Some(&holder), None, None, &gate)),
            AuthError::NameRefused(NameRefusal::Word)
        );
        let got = a
            .authenticate_gated("Holder", Some(&holder), None, None, &gate)
            .unwrap();
        assert!(got.created);
        let again = a.authenticate("", Some(&old), None, None).unwrap();
        assert_eq!(
            again.account, "admin",
            "a name taken before the list is left alone"
        );
    }

    #[test]
    fn wallet_users_register_sign_in_and_resume() {
        let dir = std::env::temp_dir().join(format!("kit-server-auth-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&db);
        let a = Accounts::open(&db).unwrap();
        let alice = user("did:privy:alice");
        assert_eq!(
            a.authenticate("", Some(&alice), None, None).unwrap_err(),
            AuthError::NameRequired
        );
        assert_eq!(
            a.authenticate("bad!", Some(&alice), None, None)
                .unwrap_err(),
            AuthError::NameRequired
        );
        let first = a.authenticate("Alice", Some(&alice), None, None).unwrap();
        assert!(first.created);
        assert_eq!(first.account, "alice");
        // A returning user gets their account whatever name they type.
        let again = a.authenticate("", Some(&alice), None, None).unwrap();
        assert!(!again.created);
        assert_eq!(again.account, "alice");
        assert_eq!(
            a.authenticate("alice", Some(&user("did:privy:other")), None, None)
                .unwrap_err(),
            AuthError::NameTaken
        );
        assert_eq!(
            a.authenticate("alice", None, None, None).unwrap_err(),
            AuthError::InvalidCredentials
        );
        let resumed = a
            .authenticate("alice", None, Some(&first.session_token), None)
            .unwrap();
        // Single use.
        assert!(
            a.authenticate("alice", None, Some(&first.session_token), None)
                .is_err()
        );
        assert!(
            a.authenticate("alice", None, Some(&resumed.session_token), None)
                .is_ok()
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn guests_play_and_are_claimed_at_sign_in() {
        let dir = std::env::temp_dir().join(format!("kit-server-guest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&db);
        let a = Accounts::open(&db).unwrap();
        let key = "k".repeat(43);
        let guest = |name: &str, key: &str| a.authenticate(name, None, None, Some(key));
        for bad in [
            "short",
            &"k".repeat(31),
            &"k".repeat(129),
            &format!("{}!", "k".repeat(42)),
        ] {
            assert_eq!(
                guest("Gus", bad).unwrap_err(),
                AuthError::InvalidCredentials
            );
        }
        // The bounds and the base64url alphabet the client's keys use.
        for (name, ok) in [
            ("Edge32", "k".repeat(32)),
            ("Edge128", "k".repeat(128)),
            ("Dash", format!("{}-_", "k".repeat(41))),
        ] {
            assert!(guest(name, &ok).unwrap().created, "{name}");
        }
        assert_eq!(guest("", &key).unwrap_err(), AuthError::NameRequired);
        let first = guest("Gus", &key).unwrap();
        assert!(first.created && first.guest);
        let reconnect = first.session_token.clone();
        // The key alone signs the guest back in, whatever name is typed.
        let again = guest("", &key).unwrap();
        assert!(!again.created);
        assert_eq!(again.id, first.id);
        assert_eq!(
            guest("gus", &"j".repeat(43)).unwrap_err(),
            AuthError::NameTaken
        );

        // A new wallet user with the key claims the guest, no name needed.
        let mut gus = user("did:privy:gus");
        gus.wallet = Some("0xEmbedded".into());
        let claimed = a.authenticate("", Some(&gus), None, Some(&key)).unwrap();
        assert!(!claimed.created && !claimed.guest);
        assert_eq!((claimed.account.as_str(), claimed.id), ("gus", first.id));
        let address: Option<String> = a
            .conn
            .query_row(
                "SELECT chain_address FROM accounts WHERE id = ?1",
                [first.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(address.as_deref(), Some("0xEmbedded"));
        // The spent key no longer reaches the account; it would start a new guest.
        assert_eq!(guest("", &key).unwrap_err(), AuthError::NameRequired);
        // Nor does a reconnect token the guest held before the claim.
        assert_eq!(
            a.authenticate("gus", None, Some(&reconnect), None)
                .unwrap_err(),
            AuthError::InvalidCredentials
        );
        assert_eq!(
            a.authenticate("", Some(&gus), None, None).unwrap().id,
            first.id
        );

        // A bound wallet user keeps their account and leaves another guest alone.
        let other = "o".repeat(43);
        let ola = guest("Ola", &other).unwrap();
        let signed = a.authenticate("", Some(&gus), None, Some(&other)).unwrap();
        assert_eq!(signed.id, first.id);
        assert_eq!(guest("", &other).unwrap().id, ola.id);

        // A new wallet user whose key names no guest makes a new account.
        let new = a
            .authenticate(
                "Nell",
                Some(&user("did:privy:nell")),
                None,
                Some(&"z".repeat(43)),
            )
            .unwrap();
        assert!(new.created);
        assert_eq!(new.account, "nell");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The staff lists only rank wallet accounts: a guest cannot take a listed name's rank, and gets
    /// it once a wallet sign-in claims the account.
    #[test]
    fn staff_lists_rank_wallet_accounts_only() {
        let dir = std::env::temp_dir().join(format!("kit-server-staff-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&db);
        let a = Accounts::open(&db).unwrap();
        let lists = |var: &str| match var {
            "ADMIN_USERNAMES" => " Boss ,other".to_string(),
            _ => String::new(),
        };
        let key = "b".repeat(43);
        a.authenticate("Boss", None, None, Some(&key)).unwrap();
        assert_eq!(a.rank_with("boss", lists), kit_sim::Rank::Player);
        a.authenticate("", Some(&user("did:privy:boss")), None, Some(&key))
            .unwrap();
        assert_eq!(a.rank_with("boss", lists), kit_sim::Rank::Admin);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn password_accounts_register_and_sign_in() {
        let a = Accounts::open(&temp_db("password")).unwrap();
        for bad in ["short", &"p".repeat(PASSWORD_MAX_BYTES + 1)] {
            assert_eq!(hash_password(bad).unwrap_err(), AuthError::PasswordLength);
        }
        let hash = hash_password("correct horse").unwrap();
        assert!(hash.starts_with("$argon2id$") && !hash.contains("correct horse"));
        assert_ne!(hash, hash_password("correct horse").unwrap(), "salted");
        assert_eq!(a.password_hash("Pat").unwrap(), None, "no account yet");

        let made = a.password_register("Pat", &hash).unwrap();
        assert!(made.created && !made.guest);
        assert_eq!(made.account, "pat");
        assert_eq!(
            a.password_register("PAT", &hash).unwrap_err(),
            AuthError::NameTaken
        );
        assert_eq!(
            a.authenticate("pat", Some(&user("0xpat")), None, None)
                .unwrap_err(),
            AuthError::NameTaken,
            "a wallet cannot take the name"
        );
        assert_eq!(
            a.password_register("", &hash).unwrap_err(),
            AuthError::NameRequired
        );

        let stored = a.password_hash(" PAT ").unwrap().unwrap();
        assert_eq!(stored, hash);
        assert!(verify_password("correct horse", Some(&stored)));
        // A wrong password and a name with no hash are refused alike, and both run the hash.
        assert!(!verify_password("wrong horse", Some(&stored)));
        assert!(!verify_password("correct horse", None));
        assert!(!verify_password(
            &"p".repeat(PASSWORD_MAX_BYTES + 1),
            Some(&stored)
        ));
        let again = a.password_sign_in("Pat", &stored).unwrap();
        assert!(!again.created && !again.guest);
        assert_eq!(again.id, made.id);
        assert_eq!(
            a.password_sign_in("Pat", "$argon2id$stale").unwrap_err(),
            AuthError::InvalidCredentials,
            "the hash the password was checked against must still be the account's"
        );

        // Reconnect tokens work as for any account.
        let resumed = a
            .authenticate("Pat", None, Some(&again.session_token), None)
            .unwrap();
        assert!(!resumed.guest);
        assert_eq!(resumed.id, made.id);
        // With characters on chain a password account holds none, so its token stops resuming.
        assert_eq!(
            a.authenticate_gated(
                "Pat",
                None,
                Some(&resumed.session_token),
                None,
                &Gate::On(None)
            )
            .unwrap_err(),
            AuthError::CharacterRequired
        );

        // Wallet accounts and guests have no password to sign in with, and keep their names.
        a.authenticate("Wal", Some(&user("0xwal")), None, None)
            .unwrap();
        a.authenticate("Gus", None, None, Some(&"g".repeat(43)))
            .unwrap();
        for name in ["Wal", "Gus"] {
            assert_eq!(a.password_hash(name).unwrap(), None);
            assert_eq!(
                a.password_register(name, &hash).unwrap_err(),
                AuthError::NameTaken
            );
        }

        // Staff lists rank a password account as they do a wallet account.
        let lists = |var: &str| match var {
            "ADMIN_USERNAMES" => "pat,gus".to_string(),
            _ => String::new(),
        };
        assert_eq!(a.rank_with("pat", lists), kit_sim::Rank::Admin);
        assert_eq!(a.rank_with("gus", lists), kit_sim::Rank::Player);
    }

    #[test]
    fn a_database_from_before_passwords_gains_the_column() {
        let db = temp_db("old-schema");
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE accounts (
                    username TEXT PRIMARY KEY,
                    permission_level TEXT NOT NULL DEFAULT 'player',
                    created_at TEXT NOT NULL, id INTEGER, privy_did TEXT, chain_address TEXT,
                    guest_key_hash TEXT, character_account TEXT, parked_did TEXT, linked_wallets TEXT,
                    character_token_id INTEGER, changed_hands INTEGER NOT NULL DEFAULT 0);
                 INSERT INTO accounts (username, permission_level, created_at, id, privy_did, chain_address, character_token_id)
                    VALUES ('old', 'admin', '1700000000', 7, '0xold', '0xold', 3);",
            )
            .unwrap();
        }
        // Opening twice: the column is added once.
        for _ in 0..2 {
            let a = Accounts::open(&db).unwrap();
            let row: (String, u64, String, u64, Option<String>) = a
                .conn
                .query_row(
                    "SELECT permission_level, id, privy_did, character_token_id, password_hash
                     FROM accounts WHERE username = 'old'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .unwrap();
            assert_eq!(row, ("admin".into(), 7, "0xold".into(), 3, None));
        }
        let a = Accounts::open(&db).unwrap();
        let old = a
            .authenticate("", Some(&user("0xold")), None, None)
            .unwrap();
        assert_eq!((old.account.as_str(), old.id), ("old", 7));
        let made = a
            .password_register("New", &hash_password("correct horse").unwrap())
            .unwrap();
        assert_eq!(made.id, 8);
    }

    #[test]
    fn sign_in_methods_parse() {
        let methods = |names: &[&str]| Methods::parse(names.iter().copied());
        let (on, off) = (true, false);
        assert_eq!(
            Methods::default(),
            Methods {
                password: on,
                wallet: off
            }
        );
        assert_eq!(
            methods(&["wallet", " password "]),
            Ok(Methods {
                password: on,
                wallet: on
            })
        );
        assert_eq!(
            methods(&["wallet"]),
            Ok(Methods {
                password: off,
                wallet: on
            })
        );
        assert_eq!(
            methods(&[]),
            Ok(Methods {
                password: off,
                wallet: off
            })
        );
        assert!(methods(&["passwd"]).is_err());
    }

    #[test]
    fn the_first_chain_address_sticks() {
        let dir = std::env::temp_dir().join(format!("kit-server-wallet-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&db);
        let a = Accounts::open(&db).unwrap();
        let address = |a: &Accounts| -> Option<String> {
            a.conn
                .query_row(
                    "SELECT chain_address FROM accounts WHERE username = 'bo'",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
        };
        let mut bo = user("did:privy:bo");
        a.authenticate("bo", Some(&bo), None, None).unwrap();
        assert_eq!(address(&a), None);
        bo.wallet = Some("0xEmbedded".into());
        a.authenticate("", Some(&bo), None, None).unwrap();
        assert_eq!(address(&a).as_deref(), Some("0xEmbedded"));
        bo.wallet = Some("0xMetaMask".into());
        a.authenticate("", Some(&bo), None, None).unwrap();
        assert_eq!(address(&a).as_deref(), Some("0xEmbedded"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ranks_come_from_the_accounts_table() {
        let dir = std::env::temp_dir().join(format!("kit-server-rank-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&db);
        let a = Accounts::open(&db).unwrap();
        let m = user("did:privy:mod");
        assert_eq!(
            a.authenticate("Mod", Some(&m), None, None).unwrap().rank,
            kit_sim::Rank::Player
        );
        a.conn
            .execute(
                "UPDATE accounts SET permission_level = 'admin' WHERE username = 'mod'",
                [],
            )
            .unwrap();
        assert_eq!(
            a.authenticate("", Some(&m), None, None).unwrap().rank,
            kit_sim::Rank::Admin
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Accounts take the next id, and a validated rename moves the login name.
    #[test]
    fn accounts_take_ids_and_renames_move_the_login_name() {
        let dir = std::env::temp_dir().join(format!("kit-server-ids-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&db);
        let a = Accounts::open(&db).unwrap();
        for (n, name) in ["alice", "bob", "carol"].iter().enumerate() {
            let got = a
                .authenticate(name, Some(&user(&format!("did:privy:{name}"))), None, None)
                .unwrap();
            assert_eq!(got.id, n as u64 + 1);
        }
        let renamed = serde_json::json!({ "name": "Alicia" });
        a.sync_names(&[("#1", &renamed)]).unwrap();
        assert_eq!(a.directory().unwrap()["alicia"], "#1");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
