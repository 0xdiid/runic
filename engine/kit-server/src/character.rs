//! Characters on chain: reads the character contract for the gateway. The Transfer listener
//! keeps the `characters` table current, and when a character is sold it ends the seller's
//! session; the account stays with the token and goes to the buyer at their next login. A login
//! reads `ownerOf` when the table's answer is older than `OWNER_TTL_MS`, never per tick.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use alloy::primitives::{Address, B256, U256};
use alloy::providers::{DynProvider, Provider, ProviderBuilder};
use alloy::rpc::types::Filter;
use alloy::sol;
use alloy::sol_types::SolEvent;

use crate::auth::{Accounts, KnownCharacter, Owned, now_ms};
use crate::console;
use crate::gate::Shared;
use crate::net::CharacterLookup;

sol! {
    #[sol(rpc)]
    contract CharacterToken {
        event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
        function ownerOf(uint256 tokenId) external view returns (address);
        function accountOf(uint256 tokenId) external view returns (address);
    }
}

const OWNER_TTL_MS: i64 = 5 * 60 * 1000;
/// ponytail: tokens anyone can send could push older ones off the list; a real paging UI if players
/// ever hold this many.
const MAX_CHOICES: usize = 20;
const POLL: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(300);
/// How long the listener fails before the operator is told.
const OUTAGE: Duration = Duration::from_secs(300);
/// The most blocks a login reads past the cursor for a fresh mint.
const UNCONFIRMED_WINDOW: u64 = 200;
/// Mints older than this many blocks (about 10 minutes on Base) are a catch-up, not news.
const FRESH_BLOCKS: u64 = 300;

/// Blocks per `eth_getLogs` (`RUNIC_LOG_CHUNK`, default 200, the most sepolia.base.org allows;
/// Alchemy's free tier allows 10 on Base).
pub(crate) fn log_chunk() -> Result<u64, String> {
    match crate::env_var("RUNIC_LOG_CHUNK") {
        None => Ok(200),
        Some(v) => match v.trim().parse() {
            Ok(n) if n >= 1 => Ok(n),
            _ => Err(format!(
                "RUNIC_LOG_CHUNK: a whole number of blocks, 1 or more, not {v}"
            )),
        },
    }
}
/// Blocks a Transfer must be under before a sale is applied, so a reorg cannot kick a seller.
/// About 10 seconds on Base; the `safe` tag waits for an L1 batch, which can take many minutes.
const CONFIRMATIONS: u64 = 5;

pub struct Characters {
    provider: DynProvider,
    /// An RPC URL can hold an API key, and transport errors quote it.
    rpc_url: String,
    token: Address,
    chain_id: u64,
    from_block: u64,
    log_chunk: u64,
    accounts: Arc<Mutex<Accounts>>,
    shared: Arc<Shared>,
    db: std::path::PathBuf,
    world: String,
    chain_checked: AtomicBool,
    /// One reader of the logs at a time: the listener, or a login that found no character.
    syncing: tokio::sync::Mutex<()>,
}

fn hex(a: Address) -> String {
    format!("{a:#x}")
}

impl Characters {
    /// The reader the environment configures; `None` when `RUNIC_CHARACTER_TOKEN` is unset.
    pub fn from_env(
        accounts: Arc<Mutex<Accounts>>,
        shared: Arc<Shared>,
        db: &std::path::Path,
        world: &str,
    ) -> Result<Option<Arc<Self>>, String> {
        let Some(token) = crate::env_var("RUNIC_CHARACTER_TOKEN") else {
            return Ok(None);
        };
        let number = |k: &str| -> Result<u64, String> {
            crate::need_env(k)?.parse().map_err(|e| format!("{k}: {e}"))
        };
        let url: alloy::transports::http::reqwest::Url = crate::need_env("RUNIC_RPC_URL")?
            .parse()
            .map_err(|e| format!("RUNIC_RPC_URL: {e}"))?;
        let rpc_url = url.as_str().trim_end_matches('/').to_string();
        let token: Address = token
            .parse()
            .map_err(|e| format!("RUNIC_CHARACTER_TOKEN: {e}"))?;
        let chain_id = number("RUNIC_CHAIN_ID")?;
        accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .bind_characters(chain_id, &hex(token))?;
        Ok(Some(Arc::new(Self {
            provider: ProviderBuilder::new().connect_http(url).erased(),
            rpc_url,
            token,
            chain_id,
            from_block: number("RUNIC_CHARACTER_FROM_BLOCK")?,
            log_chunk: log_chunk()?,
            accounts,
            shared,
            db: db.to_path_buf(),
            world: world.into(),
            chain_checked: AtomicBool::new(false),
            syncing: tokio::sync::Mutex::new(()),
        })))
    }

    pub fn lookup(self: &Arc<Self>) -> CharacterLookup {
        let me = self.clone();
        Arc::new(move |did, wallets| {
            let me = me.clone();
            Box::pin(async move { me.held(&did, &wallets).await })
        })
    }

    fn redact(&self, message: &str) -> String {
        message.replace(&self.rpc_url, "<rpc url>")
    }

    fn accounts(&self) -> MutexGuard<'_, Accounts> {
        self.accounts.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Follows the logs forever, retrying with a growing delay.
    pub async fn run(self: Arc<Self>) {
        eprintln!(
            "kit-server: characters: {} on chain {}",
            self.token, self.chain_id
        );
        let mut retry = POLL;
        let mut outage = crate::alert::Episode::new(OUTAGE, Duration::ZERO);
        loop {
            let result = self.sync().await;
            match outage.update(result.is_err(), std::time::Instant::now()) {
                Some(true) => crate::alert::post(
                    "chain",
                    4,
                    &format!(
                        "The character listener has failed for 5 minutes (RPC down?): {}",
                        result.as_ref().err().map_or("", |e| e.as_str())
                    ),
                ),
                Some(false) => {
                    crate::alert::post("chain", 4, "The character listener reads the chain again.")
                }
                None => None,
            };
            match result {
                Ok(()) => {
                    retry = POLL;
                    tokio::time::sleep(POLL).await;
                }
                Err(e) => {
                    eprintln!("kit-server: characters: {e}; retrying in {retry:?}");
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }

    /// Applies every Transfer up to `CONFIRMATIONS` blocks behind the chain's head, in order.
    pub async fn sync(&self) -> Result<(), String> {
        let _one = self.syncing.lock().await;
        if !self.chain_checked.load(Ordering::Relaxed) {
            let chain = self
                .provider
                .get_chain_id()
                .await
                .map_err(|e| self.rpc(e))?;
            if chain != self.chain_id {
                return Err(format!("RPC is chain {chain}, not {}", self.chain_id));
            }
            self.chain_checked.store(true, Ordering::Relaxed);
        }
        let head = self
            .provider
            .get_block_number()
            .await
            .map_err(|e| self.rpc(e))?;
        let confirmed = head.saturating_sub(CONFIRMATIONS);
        let mut from = self.cursor()?;
        // Back to back while behind: one request per chunk, no pause between them.
        while from <= confirmed {
            let to = confirmed.min(from + self.log_chunk - 1);
            let mut bought = Vec::new();
            for (token, minted, owner, acquired) in self.transfers(from, to, None).await? {
                self.transferred(token, &owner, acquired).await?;
                if minted && head.saturating_sub(acquired as u64 / 100_000) < FRESH_BLOCKS {
                    bought.push(format!(
                        "Character #{token} was bought (minted to {owner})."
                    ));
                }
            }
            self.accounts()
                .set_characters_synced(to)
                .map_err(|e| e.to_string())?;
            // After the cursor moves, so a retried chunk does not say it twice.
            for line in bought {
                self.shared.bought.fetch_add(1, Ordering::Relaxed);
                crate::alert::post("bought", 30, &line);
            }
            from = to + 1;
        }
        Ok(())
    }

    /// Records Transfers to `wallets` above the cursor that `ownerOf` agrees with, so a fresh mint
    /// plays at once. Nobody is kicked and the cursor stays put; `sync` applies them once confirmed.
    async fn unconfirmed(&self, wallets: &[String]) -> Result<(), String> {
        let recipients: Vec<B256> = wallets
            .iter()
            .filter_map(|w| w.parse::<Address>().ok())
            .map(|a| a.into_word())
            .collect();
        if recipients.is_empty() {
            return Ok(());
        }
        let _one = self.syncing.lock().await;
        let head = self
            .provider
            .get_block_number()
            .await
            .map_err(|e| self.rpc(e))?;
        // After a sync this is about CONFIRMATIONS blocks, which a small chunk reads in pieces.
        let mut from = self
            .cursor()?
            .max(head.saturating_sub(UNCONFIRMED_WINDOW - 1));
        let mut found = Vec::new();
        while from <= head {
            let to = head.min(from + self.log_chunk - 1);
            found.extend(self.transfers(from, to, Some(recipients.clone())).await?);
            from = to + 1;
        }
        for (token, _, to, acquired) in found {
            if let Some((owner, account)) = self.read_chain(token).await?
                && owner == to
            {
                let accounts = self.accounts();
                accounts
                    .character_transferred(token, &owner, acquired)
                    .map_err(|e| e.to_string())?;
                accounts
                    .character_checked(token, &owner, &account, acquired)
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    fn rpc(&self, e: alloy::transports::TransportError) -> String {
        self.redact(&format!("RPC: {e}"))
    }

    /// The first block the listener has not read.
    fn cursor(&self) -> Result<u64, String> {
        let synced = self
            .accounts()
            .characters_synced()
            .map_err(|e| e.to_string())?;
        Ok(synced.map_or(self.from_block, |b| b + 1))
    }

    /// Transfers in `from..=to`, to `recipients` if given: (token, minted, lowercase recipient,
    /// position).
    async fn transfers(
        &self,
        from: u64,
        to: u64,
        recipients: Option<Vec<B256>>,
    ) -> Result<Vec<(u64, bool, String, i64)>, String> {
        let mut filter = Filter::new()
            .address(self.token)
            .event_signature(CharacterToken::Transfer::SIGNATURE_HASH)
            .from_block(from)
            .to_block(to);
        if let Some(recipients) = recipients {
            filter = filter.topic2(recipients);
        }
        let logs = self
            .provider
            .get_logs(&filter)
            .await
            .map_err(|e| self.rpc(e))?;
        logs.iter()
            .map(|log| {
                let event = log.log_decode::<CharacterToken::Transfer>();
                let t = &event.map_err(|e| e.to_string())?.inner.data;
                let token: u64 = t.tokenId.try_into().map_err(|_| "token id over 64 bits")?;
                let acquired =
                    (log.block_number.unwrap_or(to) * 100_000 + log.log_index.unwrap_or(0)) as i64;
                Ok((token, t.from.is_zero(), hex(t.to), acquired))
            })
            .collect()
    }

    async fn transferred(&self, token: u64, to: &str, acquired: i64) -> Result<(), String> {
        self.accounts()
            .character_transferred(token, to, acquired)
            .map_err(|e| e.to_string())?;
        // A later Transfer, or a reorg past the confirmations, has moved it on: that Transfer
        // ends whatever this one would have.
        let owner = self.read_chain(token).await?.map(|(owner, _)| owner);
        if owner.as_deref() != Some(to) {
            return Ok(());
        }
        let sold = self
            .accounts()
            .character_moved(token, to)
            .map_err(|e| e.to_string())?;
        if let Some(account) = sold {
            eprintln!("kit-server: character {token} ({account}) was sold; ending its session");
            self.shared.lock().end_login(&account);
            // Journaled like any operator action. An offline account has nothing to end.
            let kick = console::action(&["kick".into(), account])?;
            console::queue(&self.db, &self.world, "character sale", &kick)?;
        }
        Ok(())
    }

    /// The characters `wallets` hold: the one the player's account holds first, then by most
    /// recently acquired. Each is confirmed against the chain when the table's answer has gone
    /// stale. A chain outage plays on what the table last knew.
    pub async fn held(&self, did: &str, wallets: &[String]) -> Result<Vec<Owned>, String> {
        if wallets.is_empty() {
            return Ok(Vec::new());
        }
        let mut known = self.known(wallets)?;
        if known.is_empty() {
            // Just minted or bought: the listener may not have reached it, or not confirmed it.
            self.sync().await?;
            self.unconfirmed(wallets).await?;
            known = self.known(wallets)?;
        }
        let bound = self.accounts().bound_token(did)?;
        known.sort_by_key(|c| Some(c.token_id) != bound);
        known.truncate(MAX_CHOICES);
        let mut held = Vec::new();
        for c in known {
            let last_known = |account: &String| Owned {
                token_id: c.token_id,
                owner: c.owner.clone(),
                account: account.clone(),
            };
            if now_ms() - c.checked_ms < OWNER_TTL_MS
                && let Some(account) = &c.account
            {
                held.push(last_known(account));
                continue;
            }
            match self.read_chain(c.token_id).await {
                Ok(Some((owner, account))) => {
                    let current = self
                        .accounts()
                        .character_checked(c.token_id, &owner, &account, c.acquired)
                        .map_err(|e| e.to_string())?;
                    if current && wallets.contains(&owner) {
                        held.push(Owned {
                            token_id: c.token_id,
                            owner,
                            account,
                        });
                    }
                }
                Ok(None) => self
                    .accounts()
                    .character_forgotten(c.token_id)
                    .map_err(|e| e.to_string())?,
                Err(e) => match &c.account {
                    Some(account) => {
                        eprintln!("kit-server: characters: using the last known owner: {e}");
                        held.push(last_known(account));
                    }
                    None => return Err(e),
                },
            }
        }
        Ok(held)
    }

    fn known(&self, wallets: &[String]) -> Result<Vec<KnownCharacter>, String> {
        self.accounts()
            .known_characters(wallets)
            .map_err(|e| e.to_string())
    }

    /// `ownerOf` and `accountOf`, lowercase; `None` when the token does not exist.
    async fn read_chain(&self, token: u64) -> Result<Option<(String, String)>, String> {
        let contract = CharacterToken::new(self.token, &self.provider);
        let id = U256::from(token);
        let owner = match contract.ownerOf(id).call().await {
            Ok(owner) => owner,
            Err(e) if e.as_revert_data().is_some() => return Ok(None),
            Err(e) => return Err(self.redact(&format!("ownerOf({token}) failed: {e}"))),
        };
        let account = contract
            .accountOf(id)
            .call()
            .await
            .map_err(|e| self.redact(&format!("accountOf({token}) failed: {e}")))?;
        Ok(Some((hex(owner), hex(account))))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_log_chunk_is_one_block_or_more() {
        let chunk = |v: Option<&str>| {
            // SAFETY: no other test in this binary reads or writes this variable.
            unsafe {
                match v {
                    Some(v) => std::env::set_var("RUNIC_LOG_CHUNK", v),
                    None => std::env::remove_var("RUNIC_LOG_CHUNK"),
                }
            }
            super::log_chunk()
        };
        assert_eq!(chunk(None), Ok(200));
        assert_eq!(chunk(Some(" 10 ")), Ok(10));
        assert!(chunk(Some("0")).is_err());
        assert!(chunk(Some("ten")).is_err());
        chunk(None).unwrap();
    }
}
