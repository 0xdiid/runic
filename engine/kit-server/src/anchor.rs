//! The anchor poster: posts the validator's checkpoints to the Anchor contract, one epoch per
//! checkpoint row, on its own task so the tick never waits for inclusion.
//!
//! The `checkpoints` table is the retry queue and the chain is the cursor: each post reads the
//! next row after the last epoch's `endTick`, so a failed post, a dropped transaction, a reorg or
//! a restart all resume from the same place, and the contract refuses a duplicate. On every read
//! of the cursor the last posted commitment is checked against the local journal, so a restored
//! database or a reused world name stops the poster instead of forking the log.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use crate::store::SqliteStore;
use alloy::network::EthereumWallet;
use alloy::primitives::{Address, B256, Keccak256, keccak256};
use alloy::providers::{DynProvider, Provider, ProviderBuilder};
use alloy::rpc::types::Filter;
use alloy::signers::Signer;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol_types::SolEvent;

use crate::audit::{self, Reached};
use crate::boot::Genesis;

#[allow(clippy::too_many_arguments)]
mod contract {
    use alloy::sol;

    sol! {
        #[sol(rpc)]
        #[derive(Debug)]
        contract Anchor {
            struct Epoch {
                uint64 epoch;
                uint64 startTick;
                uint64 endTick;
                bytes32 prevRoot;
                bytes32 newRoot;
                bytes32 journalCommitment;
                bytes32 packHash;
                bytes32 directoryHash;
            }

            event Anchored(
                bytes32 indexed world,
                uint64 indexed epoch,
                uint64 startTick,
                uint64 endTick,
                bytes32 prevRoot,
                bytes32 newRoot,
                bytes32 journalCommitment,
                bytes32 packHash,
                bytes32 directoryHash
            );

            error NotPoster(address caller);
            error EpochOutOfOrder(uint64 expected, uint64 got);
            error TickOutOfOrder(uint64 expectedStart, uint64 got);
            error EmptyRange(uint64 startTick, uint64 endTick);
            error RangeTooLong(uint64 startTick, uint64 endTick);
            error PrevRootMismatch(bytes32 expected, bytes32 got);

            function post(
                bytes32 world,
                uint64 epoch,
                uint64 startTick,
                uint64 endTick,
                bytes32 prevRoot,
                bytes32 newRoot,
                bytes32 journalCommitment,
                bytes32 packHash
            ) external;

            function latest(bytes32 world) external view returns (Epoch memory);
            function directory() external view returns (address);
        }

        #[sol(rpc)]
        contract Directory {
            function get(bytes32 name) external view returns (address);
        }
    }
}
pub use contract::Anchor;

/// How often to look for a new checkpoint row (one is written per minute).
const POLL: Duration = Duration::from_secs(5);
const RETRY_MIN: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(300);
const RECEIPT_TIMEOUT: Duration = Duration::from_secs(120);

/// The world's key on the Anchor contract.
pub fn world_id(world: &str) -> B256 {
    keccak256(world)
}

/// The pack's key in an epoch record.
pub fn pack_hash(pack: &str) -> B256 {
    keccak256(pack)
}

/// What an epoch record commits the journal to: keccak256 over `tick (8 bytes, big endian) ||
/// inputs root` for each tick of the range, then `start tick || keccak256(pack id) ||
/// keccak256(snapshot)` for each content epoch beginning in it. A restart's snapshot is an input to
/// the ticks after it, so it is committed like one. The roots hash the sealed payloads, so this
/// outlives erasure. A missing tick is an error.
pub fn journal_commitment(
    store: &mut SqliteStore,
    world: &str,
    from: u64,
    to: u64,
) -> Result<B256, String> {
    let rows = store
        .inputs_roots(world, from, to)
        .map_err(|e| e.to_string())?;
    let mut hash = Keccak256::new();
    let mut expected = from;
    for (tick, root) in &rows {
        if *tick != expected || root.len() != 32 {
            return Err(format!("journal tick {expected} is missing or malformed"));
        }
        hash.update(tick.to_be_bytes());
        hash.update(root);
        expected += 1;
    }
    if expected != to + 1 {
        return Err(format!("journal tick {expected} is missing"));
    }
    let epochs = store
        .epochs_beginning_in(world, from, to)
        .map_err(|e| e.to_string())?;
    for (start, pack, snapshot) in &epochs {
        hash.update(start.to_be_bytes());
        hash.update(keccak256(pack));
        hash.update(keccak256(snapshot));
    }
    Ok(hash.finalize())
}

/// Every epoch posted for `world` since `from_block`, in order, read from the event log and
/// checked against the contract's latest record so a log gap cannot pass as a shorter history.
pub async fn posted_epochs(
    provider: &DynProvider,
    chain_id: u64,
    anchor: Address,
    world: &str,
    from_block: u64,
    chunk: u64,
) -> Result<Vec<Anchor::Epoch>, String> {
    let chain = provider
        .get_chain_id()
        .await
        .map_err(|e| format!("chain id: {e}"))?;
    if chain != chain_id {
        return Err(format!("RPC is chain {chain}, not {chain_id}"));
    }
    let id = world_id(world);
    let head = provider
        .get_block_number()
        .await
        .map_err(|e| format!("block number: {e}"))?;
    let mut epochs = Vec::new();
    let mut from = from_block;
    while from <= head {
        let to = head.min(from + chunk - 1);
        let filter = Filter::new()
            .address(anchor)
            .event_signature(Anchor::Anchored::SIGNATURE_HASH)
            .topic1(id)
            .from_block(from)
            .to_block(to);
        let logs = provider
            .get_logs(&filter)
            .await
            .map_err(|e| format!("logs: {e}"))?;
        for log in &logs {
            let a = log
                .log_decode::<Anchor::Anchored>()
                .map_err(|e| e.to_string())?
                .inner
                .data;
            epochs.push(Anchor::Epoch {
                epoch: a.epoch,
                startTick: a.startTick,
                endTick: a.endTick,
                prevRoot: a.prevRoot,
                newRoot: a.newRoot,
                journalCommitment: a.journalCommitment,
                packHash: a.packHash,
                directoryHash: a.directoryHash,
            });
        }
        from = to + 1;
    }
    let latest = Anchor::new(anchor, provider)
        .latest(id)
        .call()
        .await
        .map_err(|e| format!("latest: {e}"))?;
    if latest.epoch != epochs.last().map_or(0, |e| e.epoch) {
        return Err(format!(
            "the contract is at epoch {} but the logs from block {from_block} end at {}",
            latest.epoch,
            epochs.last().map_or(0, |e| e.epoch)
        ));
    }
    Ok(epochs)
}

/// Checks a posted log against this database: each epoch's journal commitment and pack, and that
/// replaying the journal from the named packs reaches each posted root. Returns the ticks
/// replayed. Roots come from the replay itself, never from the rows the poster read.
pub fn check_epochs(
    store: &mut SqliteStore,
    base: &Genesis,
    posted: &[Anchor::Epoch],
) -> Result<u64, String> {
    let world = base.state.world.clone();
    for (i, e) in posted.iter().enumerate() {
        let n = e.epoch;
        if n != i as u64 + 1 {
            return Err(format!("epoch {n} is number {} in the log", i + 1));
        }
        if i > 0
            && (e.prevRoot != posted[i - 1].newRoot
                || e.startTick != posted[i - 1].endTick.saturating_add(1))
        {
            return Err(format!("epoch {n} does not continue epoch {}", n - 1));
        }
        let journal = journal_commitment(store, &world, e.startTick, e.endTick)
            .map_err(|err| format!("epoch {n}: {err}"))?;
        if journal != e.journalCommitment {
            return Err(format!(
                "epoch {n}: ticks {}..={} commit to another journal",
                e.startTick, e.endTick
            ));
        }
        let pack = store
            .pack_at(&world, e.endTick)
            .map_err(|err| err.to_string())?
            .ok_or(format!("epoch {n}: no content epoch before its last tick"))?;
        if pack_hash(&pack) != e.packHash {
            return Err(format!("epoch {n}: posted for another pack than {pack}"));
        }
    }
    // A tick can have two roots: the tick's own, and a new content epoch's resume there (the pack's
    // sandbox is rebuilt). A checkpoint row at that tick may hold either.
    let mut roots: BTreeMap<u64, Vec<B256>> = BTreeMap::new();
    let ticks = audit::replay(store, base, 0, |reached| match reached {
        Reached::EpochStart(tick, root) => {
            roots.split_off(&(tick + 1));
            roots.entry(tick).or_default().push(root.into());
        }
        Reached::Tick(tick, root) => roots.entry(tick).or_default().push(root.into()),
    })?;
    let reached = |tick: u64, root: B256| roots.get(&tick).is_some_and(|r| r.contains(&root));
    if let Some(first) = posted.first()
        && !reached(first.startTick.saturating_sub(1), first.prevRoot)
    {
        return Err(format!(
            "epoch 1 starts from a root the replay does not reach at tick {}",
            first.startTick.saturating_sub(1)
        ));
    }
    for e in posted {
        if !reached(e.endTick, e.newRoot) {
            return Err(format!(
                "epoch {}: tick {} replays to another root than the posted {}",
                e.epoch, e.endTick, e.newRoot
            ));
        }
    }
    Ok(ticks)
}

/// `kit-server verify-anchor`: reads the log the environment names and checks it against this
/// database. The anchor and chain as the poster's, plus `RUNIC_ANCHOR_FROM_BLOCK`.
pub async fn posted_from_env(world: &str) -> Result<Vec<Anchor::Epoch>, String> {
    let need = crate::need_env;
    let anchor: Address = need("RUNIC_ANCHOR")?
        .parse()
        .map_err(|e| format!("RUNIC_ANCHOR: {e}"))?;
    let chain_id = need("RUNIC_CHAIN_ID")?
        .parse()
        .map_err(|e| format!("RUNIC_CHAIN_ID: {e}"))?;
    let from_block = need("RUNIC_ANCHOR_FROM_BLOCK")?
        .parse()
        .map_err(|e| format!("RUNIC_ANCHOR_FROM_BLOCK: {e}"))?;
    let url: alloy::transports::http::reqwest::Url = need("RUNIC_RPC_URL")?
        .parse()
        .map_err(|e| format!("RUNIC_RPC_URL: {e}"))?;
    let secret = url.as_str().trim_end_matches('/').to_string();
    let provider = ProviderBuilder::new().connect_http(url).erased();
    let chunk = crate::character::log_chunk()?;
    posted_epochs(&provider, chain_id, anchor, world, from_block, chunk)
        .await
        .map_err(|e| e.replace(&secret, "<rpc url>"))
}

/// Where the log stands: the last tick covered and the root it ended on.
#[derive(Clone, Copy, Debug)]
struct Cursor {
    epoch: u64,
    tick: u64,
    root: B256,
}

pub struct Poster {
    store: SqliteStore,
    world: String,
    id: B256,
    chain_id: u64,
    provider: DynProvider,
    /// An RPC URL can hold an API key, and transport errors quote it.
    rpc_url: String,
    anchor: Address,
    signer: Address,
    cursor: Option<Cursor>,
}

impl Poster {
    /// The poster the environment configures; `None` when `RUNIC_ANCHOR` is unset or empty.
    pub async fn from_env(db: &Path, world: &str) -> Result<Option<Self>, String> {
        let need = crate::need_env;
        let Some(anchor) = crate::env_var("RUNIC_ANCHOR") else {
            return Ok(None);
        };
        let anchor: Address = anchor.parse().map_err(|e| format!("RUNIC_ANCHOR: {e}"))?;
        let chain_id = need("RUNIC_CHAIN_ID")?
            .parse()
            .map_err(|e| format!("RUNIC_CHAIN_ID: {e}"))?;
        let wallet = wallet(&need("RUNIC_ANCHOR_SIGNER")?, chain_id).await?;
        let poster = Self::new(db, world, &need("RUNIC_RPC_URL")?, chain_id, anchor, wallet)?;
        poster.check().await?;
        Ok(Some(poster))
    }

    pub fn new(
        db: &Path,
        world: &str,
        rpc_url: &str,
        chain_id: u64,
        anchor: Address,
        wallet: EthereumWallet,
    ) -> Result<Self, String> {
        let url: alloy::transports::http::reqwest::Url =
            rpc_url.parse().map_err(|e| format!("RPC URL: {e}"))?;
        let rpc_url = url.as_str().trim_end_matches('/').to_string();
        let signer = wallet.default_signer().address();
        // The default nonce manager caches, and a post that reverts in gas estimation can still
        // advance it, leaving every later transaction behind a gap. Ask the chain each time.
        let provider = ProviderBuilder::new()
            .disable_recommended_fillers()
            .with_gas_estimation()
            .with_simple_nonce_management()
            .with_chain_id(chain_id)
            .wallet(wallet)
            .connect_http(url);
        Ok(Self {
            store: SqliteStore::open(db).map_err(|e| e.to_string())?,
            world: world.into(),
            id: world_id(world),
            chain_id,
            provider: provider.erased(),
            rpc_url,
            anchor,
            signer,
            cursor: None,
        })
    }

    /// At boot: the RPC is on the configured chain and the signer is the Directory's
    /// `anchorPoster`. An RPC that does not answer is left to the poster's retries.
    pub async fn check(&self) -> Result<(), String> {
        let chain = match self.provider.get_chain_id().await {
            Ok(chain) => chain,
            Err(e) => {
                let e = format!("{e}").replace(&self.rpc_url, "<rpc url>");
                eprintln!("kit-server: anchor poster: RPC down at boot, not checked: {e}");
                return Ok(());
            }
        };
        if chain != self.chain_id {
            return Err(format!("RPC is chain {chain}, not {}", self.chain_id));
        }
        let read = |e: alloy::contract::Error| {
            format!("reading the anchor poster: {e}").replace(&self.rpc_url, "<rpc url>")
        };
        let directory = Anchor::new(self.anchor, &self.provider)
            .directory()
            .call()
            .await
            .map_err(read)?;
        let poster = contract::Directory::new(directory, &self.provider)
            .get(keccak256("anchorPoster"))
            .call()
            .await
            .map_err(read)?;
        if poster != self.signer {
            return Err(format!(
                "the signer is {}, but the Directory's anchorPoster is {poster}",
                self.signer
            ));
        }
        Ok(())
    }

    /// Posts forever, retrying with a growing delay. Rereads the chain after any failure.
    pub async fn run(mut self) {
        eprintln!(
            "kit-server: anchor poster: world {} ({}) to {} on chain {}",
            self.world, self.id, self.anchor, self.chain_id
        );
        let mut retry = RETRY_MIN;
        loop {
            match self.step().await {
                Ok(true) => retry = RETRY_MIN,
                Ok(false) => {
                    retry = RETRY_MIN;
                    tokio::time::sleep(POLL).await;
                }
                Err(e) => {
                    eprintln!("kit-server: anchor poster: {e}; retrying in {retry:?}");
                    self.cursor = None;
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }

    /// Posts the next epoch if a checkpoint is waiting. True when one was posted.
    pub async fn step(&mut self) -> Result<bool, String> {
        let result = self.post_next().await;
        result.map_err(|e| e.replace(&self.rpc_url, "<rpc url>"))
    }

    async fn post_next(&mut self) -> Result<bool, String> {
        let cursor = match self.cursor {
            Some(c) => c,
            None => match self.read_cursor().await? {
                Some(c) => *self.cursor.insert(c),
                None => return Ok(false),
            },
        };
        let next = self
            .store
            .next_checkpoint(&self.world, Some(cursor.tick))
            .map_err(|e| e.to_string())?;
        let Some((end, root)) = next else {
            return Ok(false);
        };
        let new_root = B256::try_from(&root[..]).map_err(|_| "a state root is not 32 bytes")?;
        let start = cursor.tick + 1;
        let epoch = cursor.epoch + 1;
        let commitment = journal_commitment(&mut self.store, &self.world, start, end)?;
        let pack = self
            .store
            .pack_at(&self.world, end)
            .map_err(|e| e.to_string())?
            .ok_or(format!("no content epoch before tick {end}"))?;

        let anchor = Anchor::new(self.anchor, &self.provider);
        let call = anchor.post(
            self.id,
            epoch,
            start,
            end,
            cursor.root,
            new_root,
            commitment,
            pack_hash(&pack),
        );
        // ponytail: no fee bump for a stuck transaction; the next try queues behind it and
        // reverts harmlessly. Add replacement if Base ever leaves one pending past the timeout.
        let pending = call.send().await.map_err(|e| {
            match e.as_decoded_interface_error::<Anchor::AnchorErrors>() {
                Some(revert) => format!("epoch {epoch} reverted: {revert:?}"),
                None => format!("epoch {epoch}: {e}"),
            }
        })?;
        let receipt = pending
            .with_timeout(Some(RECEIPT_TIMEOUT))
            .get_receipt()
            .await
            .map_err(|e| format!("epoch {epoch} receipt: {e}"))?;
        if !receipt.status() {
            return Err(format!(
                "epoch {epoch} reverted in {}",
                receipt.transaction_hash
            ));
        }
        eprintln!(
            "kit-server: anchored epoch {epoch} (ticks {start}..={end}) in {}",
            receipt.transaction_hash
        );
        self.cursor = Some(Cursor {
            epoch,
            tick: end,
            root: new_root,
        });
        Ok(true)
    }

    /// The chain's position, checked against the local journal. Before the first epoch the log
    /// starts from the world's first checkpoint; `None` until there is one.
    async fn read_cursor(&mut self) -> Result<Option<Cursor>, String> {
        let chain = self
            .provider
            .get_chain_id()
            .await
            .map_err(|e| format!("chain id: {e}"))?;
        if chain != self.chain_id {
            return Err(format!("RPC is chain {chain}, not {}", self.chain_id));
        }
        let last = Anchor::new(self.anchor, &self.provider)
            .latest(self.id)
            .call()
            .await
            .map_err(|e| format!("latest: {e}"))?;
        if last.epoch == 0 {
            let first = self
                .store
                .next_checkpoint(&self.world, None)
                .map_err(|e| e.to_string())?;
            return first
                .map(|(tick, root)| {
                    Ok(Cursor {
                        epoch: 0,
                        tick,
                        root: B256::try_from(&root[..])
                            .map_err(|_| "a state root is not 32 bytes")?,
                    })
                })
                .transpose();
        }
        let local = journal_commitment(&mut self.store, &self.world, last.startTick, last.endTick)?;
        if local != last.journalCommitment {
            return Err(format!(
                "epoch {} on chain commits to another journal for ticks {}..={} (a restored \
                 database or a reused world name); not posting",
                last.epoch, last.startTick, last.endTick
            ));
        }
        // An idle range commits the same in any world, so its root must match too. Only a restart
        // at this tick may have rewritten the row.
        let row = self
            .store
            .checkpoint_root(&self.world, last.endTick)
            .map_err(|e| e.to_string())?;
        let resumed = self
            .store
            .epochs_beginning_in(&self.world, last.endTick + 1, last.endTick + 1)
            .map_err(|e| e.to_string())?;
        if row.as_deref() != Some(&last.newRoot[..]) && resumed.is_empty() {
            return Err(format!(
                "epoch {} on chain ends on another root at tick {} (a restored database or a \
                 reused world name); not posting",
                last.epoch, last.endTick
            ));
        }
        Ok(Some(Cursor {
            epoch: last.epoch,
            tick: last.endTick,
            root: last.newRoot,
        }))
    }
}

/// A signer from `keystore:<path>` (password in `RUNIC_ANCHOR_PASSWORD_FILE`) or `aws-kms:<key id>`.
async fn wallet(spec: &str, chain_id: u64) -> Result<EthereumWallet, String> {
    match spec.split_once(':') {
        Some(("keystore", path)) => {
            let file = std::env::var("RUNIC_ANCHOR_PASSWORD_FILE")
                .map_err(|_| "RUNIC_ANCHOR_PASSWORD_FILE is not set")?;
            let password = std::fs::read_to_string(&file).map_err(|e| format!("{file}: {e}"))?;
            let mut signer = PrivateKeySigner::decrypt_keystore(path, password.trim_end())
                .map_err(|e| format!("{path}: {e}"))?;
            signer.set_chain_id(Some(chain_id));
            eprintln!("kit-server: anchor poster address {}", signer.address());
            Ok(signer.into())
        }
        #[cfg(feature = "aws-kms")]
        Some(("aws-kms", key)) => {
            let config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
            let client = aws_sdk_kms::Client::new(&config);
            let signer = alloy::signers::aws::AwsSigner::new(client, key.into(), Some(chain_id))
                .await
                .map_err(|e| format!("aws-kms: {e}"))?;
            eprintln!("kit-server: anchor poster address {}", signer.address());
            Ok(signer.into())
        }
        _ => Err(format!(
            "RUNIC_ANCHOR_SIGNER {spec:?} is not keystore:<path> or aws-kms:<key id>"
        )),
    }
}
