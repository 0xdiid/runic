<!-- Research report behind onchain-stages.html. Synthesized 2026-10-29 from seven web research passes and reorganized the same day into one section per stage; every claim carries its source link. Figures are vendor or aggregator sourced and dated in the text. Chain: Base, decided 2026-10-29. -->

# Runic on Base, one stage at a time

## Summary

Runic goes on chain by anchoring what the engine already produces, not by rewriting the engine. Every input is journaled, every 600 ms tick produces a SHA-256 state root over ten areas, a validator thread replays the journal and halts on mismatch, and the Store, Identity, Assets, Journal and Seed ports were designed to be swapped for chain adapters. So "on-chain X" is never "write X to a contract every tick"; it is "which slice of the journal and state root gets committed to Base, and who can act on it from outside the server."

Three decisions are fixed as of 2026-10-29:

- **The chain is Base.** Everything each stage depends on is already deployed there, and Runic will never run a chain of its own.
- **Stage 1 is a character the player buys and can sell, with a naked ERC-6551 account created in the mint transaction.** Paid inside Privy's funding flow, minted by the player's own wallet, tradable from day one. No traits, no items, no on-chain renderer at stage 1. Every later stage fills that account or amends the contract behind it; none redeploys it.
- **The player's wallet does every transaction; Runic signs vouchers, never transactions.** Exports, listings, fills and imports are signed by the player's key and executed through the character's account, with gas sponsored. The server's authority is expressed as EIP-712 vouchers the contracts check.
- **Every later stage is reachable from stage 1 without redeploying anything a player holds.** Three contracts are UUPS proxies for stated reasons; everything else is immutable and replaced by re-pointing.

The build order, with the candidate idea each stage came from:

| Stage | Name | From candidate | One line |
|---|---|---|---|
| 0 | Anchor the journal, swap the seed | new | Validator posts roots and a journal hash every checkpoint; randomness comes from drand |
| 1 | Character token with a naked account | 1 | Bought inside Privy, minted by the player's wallet, tradable, with an empty token-bound account |
| 2 | Dynamic metadata | 2 | The token's image shows the equipped kit, signed, a little late |
| 3 | Verifiable sessions | 7, absorbs 9 and half of 8 | Fights as replayable sessions with a challenge window and a zk proof on dispute |
| 4 | Exported items into the character account | 3 | Items leave the bank into the stage 1 account, minted by the player's wallet on a server voucher, and come back by burning |
| 5 | Item market at the stall | 4 | Seaport orders validated by a game zone; the Grand Exchange as a per-tick batch |
| 6 | Location deeds | 10 | ERC-721 plots and leases; decorations as signed content-pack deltas, never gas per item |
| 7 | Content registry | 11 | Bonded optimistic registry of pack hashes behind the AI authoring pipeline |
| 8 | Zone presence | 6, reframed | Attestations or proofs that a character is in a zone; never custody |
| 9 | Gold token | 5 | Dual currency with a gated exit; last, or never |
| dropped | Chat text on chain | 8 | Journal commitments already cover it; text must stay deletable |
| dropped | Per-move position writes | 9 | Every position is already in the per-tick root |
| dropped | Custody of the character by a zone | 6 | A honeypot with a transfer per zone change; replaced by stage 8 |

Two measurements gate any dates: the zkVM cycle count of one tick (decides whether stage 3 proving costs $2 or $24 per world-hour) and the compressed journal byte rate per player (decides where session slices go). Both are about a day of work against the existing engine.

## Day 0: the launch set

Two stages open on day 0, stage 0 without the seed swap and stage 1 in full. The one thing a player sees is a price, inside Privy's own screens, at the first Privy sign-in; visitors before that have no Privy session, because Privy meters sessions. The test for the launch set is "what cannot be retrofitted," not "what is cheap":

- The character contract's address is an input to every token-bound account address, so it must be the final address from the first mint.
- The account must exist from the first mint, or the first players have a different kind of character from everyone after.
- The anchor log must start on day 0, or the first epochs are never evidence.
- The council and its 48-hour notice must exist before the first amendment is needed, because the first amendment is the one nobody planned.

Eight things, in build order:

| # | Thing | Kind | Size |
|---|---|---|---|
| 1 | Anchor log (the Counting Stone): one event and the latest epoch record per world | Stone | About 60 lines of Solidity |
| 2 | Directory: names to addresses, council-written, snapshotted into every epoch record | Stone, owned | About 40 lines |
| 3 | Character token: ERC-721, ERC-2981, ERC-4906, a mint paid in USDC that calls the registry, renderer and signer pointers; tradable from day one | Charter (UUPS) | OpenZeppelin 5.x upgradeable, ERC-7201 storage |
| 4 | The empty account: canonical ERC-6551 registry and Tokenbound v3 proxy, created in the mint transaction | Theirs | Zero lines of ours |
| 5 | Council: Safe multisig behind an OpenZeppelin `TimelockController` at 48 hours, owning the charter and the Directory | Theirs | Configuration; rehearsed once on Base Sepolia |
| 6 | Anchor poster: a Journal port adapter in the validator with a local retry queue and its own KMS key | Server | Rust, a few hundred lines plus an RPC client |
| 7 | The purchase at the gate: Privy funding delivers USDC, the player's wallet signs the mint, `auth.rs` records `character_token_id` and `character_account` and reads `ownerOf` at join with a cache and a Transfer listener | Server and client | Rust, two columns, one hook, one price |
| 8 | Renderer v1: returns the off-chain `tokenURI` with a static portrait and name, so the token shows on OpenSea at all | Stone | About 30 lines |

Not on day 0, on purpose: the drand seed. It changes the feel of high-stakes rolls by 3 to 6 s and is only needed before stage 3. Anchors posted before the swap still prove what the server committed to; they are not replayable by outsiders until the seed is public. Also not on day 0: metadata updates, sessions, items, markets, deeds, the registry, attestations and any token. Each is an amendment to the charter or a new stone the Directory points at.

Day 0 is done when: a player buys with a card inside the Privy modal and the token and account appear under their wallet on Basescan with nothing in it; join reads `ownerOf` through the cache and selling the character on Base ends the session within a minute and hands it to the buyer at login; every epoch since launch has a record on the anchor log and a replay from the journal plus the named packs reproduces the posted root; one amendment has been rehearsed on Base Sepolia (proposed, 48 hours waited, executed, storage validated, token ids and account addresses unchanged); the mint transaction has been measured on Base Sepolia; and no player has seen a wallet, a gas error or the word "chain," only a price.

Cost: about ten cents per world-hour for anchors and about a cent of gas per mint, to be measured; the onramp provider's fee is the real per-player cost and Privy's docs do not quote it.

## Foundations: what the engine already gives every stage

The deterministic tick `step(state(t), inputs(t), seed(t)) -> state(t+1)` with integer math, BTreeMap ordering, no wall clock and fuel-bounded content is exactly the shape a zkVM guest or a fraud-proof re-executor wants, and the per-tick journal records (`u8 kind || u32 playerId || u32 len || bytes`) are exactly the data a rollup posts for ordering and availability. Paima, the closest existing hybrid design, posts inputs to an EVM chain for ordering and has nodes re-execute a packaged state-transition executable, tied to block time at 1 to 2 s; Runic has all of that already and runs faster ([Paima docs](https://docs.paimastudios.com/)). Argus's World Engine runs a 20 tick/s Go shard next to an asynchronous EVM base shard for assets, which is structurally "Runic plus an asset chain," and the team is rewriting it from scratch ([Four Pillars](https://research.4pillars.io/en/research/argus-road-to-intergame-thesis); [world-engine repo](https://github.com/argus-Labs/world-engine)). The lesson from both: the contract interface, not the engine, is what gets built.

Three primitives cover every stage below.

1. **The commitment.** The validator thread, the only process that writes saves today and therefore the one that knows which state is validated, posts `(epoch, startTick, endTick, prevRoot, newRoot, journalCommitment)`. A Base transaction with about 100 bytes of calldata costs a fraction of a cent, so posting once per 100-tick checkpoint (every 60 s) is about 60 transactions and about $0.10 per hour regardless of player count ([growthepie](https://docs.growthepie.com/metric-reference/metric-reference/txcosts); [arXiv 2606.22206](https://arxiv.org/html/2606.22206v1)).
2. **The explicit transfer.** A mint, burn or move of a token that the server signs from a scoped key, batched and asynchronous, never inside the tick path. The 600 ms tick reads chain state at join or at explicit import points and never waits for inclusion.
3. **The verifiable replay.** `replay(prevRoot, journalBytes, seeds) -> newRoot` compiled for SP1 or RISC Zero, verified by a Groth16 wrapper at roughly 210,000 to 300,000 gas through the RISC Zero verifier router that is deployed on Base ([nebra hackmd](https://hackmd.io/@nebra-one/ByoMB8Zf6); [RISC Zero verifier contracts](https://dev.risczero.com/api/blockchain-integration/contracts/verifier)). Open proof markets quoted a median of $0.04 per billion RISC-V cycles in January 2026 ([Boundless](https://boundlessfdn.org/blog/boundless-network-update)); at 6,000 ticks per hour and a guessed 10M cycles per tick that is about $2.40 per world-hour, and $24 at 100M cycles. Cycles per tick must be measured with SP1's cycle tracker before any proving stage is scheduled ([Succinct docs](https://docs.succinct.xyz/docs/sp1/optimizing-programs/cycle-tracking)).

The journal itself is a different cost class from commitments. At the engine's upper bound of 50 KB/s it is 180 MB per hour, about 1,400 blobs per hour, roughly $30 per hour on Ethereum blobs at May 2026 averages ($0.169 per MB), and blob retention is only about 18 days ([growthepie DA](https://www.growthepie.com/answers/what-is-data-availability); [EIP-4844](https://eips.ethereum.org/EIPS/eip-4844)). Realistic delta-encoded, compressed journals are 10 to 100x smaller. The baseline is therefore: commitments on chain every checkpoint, the journal in object storage with a retrievability commitment, and journal slices posted to blobs only when a stage needs a challenger to be able to fetch them.

## Stage 0: anchor the journal and swap the seed

**Goal.** Make the journal and the per-tick roots public evidence, and replace the server's secret randomness with a public beacon, so every later stage can be checked by someone who is not the server.

**What the player sees.** Nothing. In world terms the Counting Stone in the square shows the last sealed epoch, which is a ledger stone, not a wallet. The only in-game change is that high-stakes rolls (rare drops, PvP damage) resolve 3 to 6 s after the action, which the client hides with predicted outcomes for low-stakes rolls and a "pending" badge for high-stakes ones.

**What changes in Runic.**

- *Validator thread.* After each 100-tick checkpoint it builds an epoch record `(epoch, startTick, endTick, prevRoot, newRoot, journalCommitment, packHash, directoryHash)` and hands it to a new Journal port adapter that posts it to Base. Posting is asynchronous with a local retry queue; the tick never waits for inclusion.
- *Seed port.* Today `seed(t) = H(worldSecret, t, inputsRoot(t))` is unpredictable to players but unverifiable to anyone without the secret, and it lets the server grind outcomes by choosing when to include inputs. The replacement is `seed_t = H(drand_sig(round r(t)), t, inputsRoot_t)`, where `r(t)` is the first drand round published after the tick's inputs were sealed. drand quicknet and evmnet publish every 3 s, so one round seeds five consecutive ticks, and evmnet is on BN254 so the EVM precompiles can verify it on Base ([drand docs](https://docs.drand.love/developer/)). Nobody, server included, sees the seed before inputs are committed. DETERMINISM.md already anticipates this swap. A fallback policy for a stale beacon (halt randomness-dependent outcomes, or continue on the last round with the lag journaled) must be chosen and journaled.
- *Journal.* Chat-kind records (chat, friends chat, private messages, `::` commands) are hashed before any journal slice is ever posted to blobs, so a challenger can verify the inputs root while the text stays deletable. The full journal stays in object storage.
- *Config.* Chain id, RPC endpoints and contract addresses live in `deploy/runic.env`, nowhere in engine code.
- *Keys.* The anchor poster uses a dedicated key in a KMS, never the operator's key.

**On chain, on Base.**

- `Anchor`, a stone (immutable): append-only log of epoch records, one `Anchored` event and the latest record per world in storage.
- `Directory`, an owned stone: a name-to-address table (character token, items, verifiers, zones) written only by the council, read by the server and clients, and snapshotted by hash into every epoch record.

**Off-chain services.** The anchor poster (inside the validator or beside it), a drand client, and the object store that holds the journal with a retrievability commitment.

**Cost.** About 60 transactions per hour at the Base median of $0.0016 is about $0.10 per world-hour. Chainlink VRF v2.5 at roughly 210,000 gas per request plus a 20 to 24% premium was considered for randomness and rejected for anything per tick ([Chainlink VRF billing](https://docs.chain.link/vrf/v2-5/billing)).

**Done when.** Every epoch has a posted record; a third party can download the journal and the content packs, replay, and reproduce the posted root; every seed can be recomputed from a published drand round.

**Risks.** drand liveness and the fallback policy; the 3 to 6 s wait on high-stakes rolls; key management for the poster.

## Stage 1: the character token with a naked account (candidate 1)

**Goal.** Every character is an ERC-721 on Base that the player buys, owns and can sell, with an ERC-6551 token-bound account that exists from the same transaction and holds nothing yet. Decided 2026-10-29, revised the same day from soulbound to tradable.

**What the player sees.** A price, inside Privy's own screens, and nothing else. The warden sells a name in the book and hands over an empty purse; the player sees the price and neither of the other two. There is no external wallet, no gas, no word "chain." Pirate Nation launched with Founder's Pirate NFTs required to play and then added a free, soulbound Gen1 pirate so new players could "jump straight into the game"; Parallel, Pixels and Nifty Island are free to play with NFTs affecting rewards only; Sky Strife's Season Pass gated premium matches, not entry ([DappRadar on Pirate Nation](https://dappradar.com/blog/check-out-pirate-nation-and-learn-how-to-earn-pirate); [Epic Games Parallel FAQ](https://store.epicgames.com/p/parallel-tcg-faq-c3f1b3)). Gating entry on a mint cuts the funnel and reproduces the mistake Pirate Nation reversed.

**What changes in Runic.**

- *Payment.* The player pays inside Privy's funding flow: card, Apple Pay or Google Pay through Stripe in the US and EU, Meld in 100 or more countries once Runic completes Meld's business verification, MoonPay and Coinbase as fallbacks, delivering USDC on Base to the embedded wallet; KYC is the provider's (Stripe's runs through Link) and Privy's docs quote neither fees nor minimums ([Privy card onramps](https://docs.privy.io/wallets/funding/fiat-onramp)). The player's wallet then signs the mint, paying the price in USDC, with gas covered by Privy's native EIP-7702 sponsorship ([Privy gas overview](https://docs.privy.io/wallets/gas-and-asset-management/gas/overview)). The server, which already verifies Privy's ES256 access token offline in `kit-server/src/auth.rs` and stores `accounts.chain_address`, only observes the mint and records it ([Privy access tokens](https://docs.privy.io/authentication/user-authentication/access-tokens)).
- *Where the price sits.* Decided 2026-10-29: at the first Privy sign-in, because that is where Privy's meter starts. Privy bills by monthly active user, defined as "any Privy-authenticated user with at least one active session in the last 30 days," not by wallet creation or by mint: free to 499 MAU, $299 a month from 500 to 2,499, $499 from 2,500 to 9,999, and above 10,000 a $2,000 base plus $0.05 per MAU and $0.01 per signature beyond the 50,000 free signatures ([Privy pricing](https://www.privy.io/pricing)). A free visitor area that signs players into Privy would therefore cost Runic between $0.05 and $0.60 per visitor-month before any of them paid. So visitors play anonymously with no Privy session (a guest path in the Identity port and `auth.rs`, which today requires a Privy token), and the purchase is one flow: Privy sign-up, funding, mint, with the guest's progress bound to the new account at that moment. The record still says never gate entry on a mint; the anonymous visitor area is how to charge without repeating Pirate Nation's mistake.
- *What Privy charges per action.* Every `eth_sendTransaction` or `personal_sign` from an embedded wallet is a signature: the mint, each export, each listing, each fill. 50,000 a month are free on every Developer plan; above that, $0.01 each on pay-as-you-go and "as low as $0.001" on Enterprise. Gas sponsorship is billed from prepaid credits at the network's cost plus a convenience fee Privy does not publish; postpaid billing is Enterprise-only ([Privy gas setup](https://docs.privy.io/wallets/gas-and-asset-management/gas/setup)). Onramp fees are the provider's: Stripe is the merchant of record and handles KYC and sanctions screening but publishes no percentage for the onramp (access is by application); MoonPay charges partner-referred users up to 4.5% with a minimum of about $3.99; Coinbase prices as a spread ([Stripe onramp](https://docs.stripe.com/crypto/onramp); [MoonPay pricing disclosure](https://moonpay.com/legal/pricing_disclosure); [Coinbase Onramp FAQ](https://docs.cdp.coinbase.com/onramp/additional-resources/faq)).
- *Accounts table.* Two new columns beside `chain_address`: `character_token_id` and `character_account` (the token-bound account address). The account address is CREATE2 arithmetic over `(implementation, token contract, token id, chain id, salt)`, and the registry's `account` view returns it before deployment, so the server can record it before the mint lands ([EIP-6551](https://eips.ethereum.org/EIPS/eip-6551)).
- *Identity port.* An account holds zero or more characters; the player picks one at login. One `ownerOf` read against the character contract at join, cached per account for minutes and rechecked at join, never per tick, with a Transfer-event listener that ends the session when the character is sold and hands it to the buyer at their next login. SIWE is unnecessary unless players bypass Privy with an external wallet; EIP-4361 then needs per-login nonces, domain binding and ERC-1271 ([EIP-4361](https://eips.ethereum.org/EIPS/eip-4361)).
- *Uniqueness.* None needed: the price is the sybil cost, and there is no `hasMinted` check. Coinbase Verifications publishes about 634,000 KYC attestations on Base via EAS, readable from the mint contract if a stronger check is ever wanted; Base's Verify Onchain is Sepolia-only ([base.easscan.org](https://base.easscan.org/schema/view/0xf8b05c79f090979bf4a80270aba232dff11a10d9ca55c4f88de95317970f0de9); [Base Verify Onchain](https://docs.base.org/apps/guides/verify-onchain)).

**On chain, on Base.**

- `CharacterToken`, a charter (UUPS proxy, see the upgradeability section): ERC-721, transferable from day one, ERC-2981 royalties, ERC-4906 for stage 2, a renderer pointer and a signer pointer for stage 2. The mint function takes the price in USDC from the caller, mints to the caller's embedded wallet, calls the canonical ERC-6551 registry's `createAccount` with the Tokenbound v3 `AccountProxy` as implementation, and initializes the new account with the Tokenbound implementation, all in one player-signed transaction ([Tokenbound deployments](https://docs.tokenbound.org/contracts/deployments)). ERC-5192 is not used; the earlier soulbound design was dropped on 2026-10-29 because characters are meant to be tradable at their core.
- The ERC-6551 registry at `0x000000006551c19487814612e58FE06813775758`, the Tokenbound `AccountProxy` at `0x55266d75D1a14E4572138116aF39863Ed6596E7F` and the account implementation at `0x41C8f39463A868d3A88af00cd0fe7102F30E44eC`, all canonical on Base and not Runic's to change.
- The character contract rejects any transfer whose recipient is a character's account, Chonks' `CantTransferToTBAs` rule, so a character can never be nested inside another character's purse and the stage 8 custody design stays closed by construction ([Sourcify ChonksMain](https://sourcify.dev/server/v2/contract/8453/0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9?fields=sources,compilation)).

**Cost.** A standard ERC-721 mint is about 85,000 gas and `createAccount` about 80,000 in reference tests, so cents of sponsored gas per player at 2026 Base prices; the onramp provider's fee and KYC are the real cost. Measure the combined transaction on Base Sepolia before quoting it ([Monad NFT guide, mint benchmarks](https://docs.monad.xyz/guides/build-with-nfts); [Pimlico pricing](https://docs.pimlico.io/pricing)).

**Precedent.** Chonks on Base creates a Tokenbound v3 account per body in the mint transaction and minted 80,000 in a day ([Chonks contracts](https://www.chonks.xyz/smart-contracts)).

**Done when.** A player buys with a card inside the Privy modal; the token and account appear under their wallet on Basescan with nothing in it; join reads `ownerOf`; selling the character ends the session and hands the buyer the character at login.

**Risks.** ERC-6551 has been in Review since 2023; its author said in February 2025 that finalization waits on marketplace bait-and-switch (drain the account right before a sale closes) and EOF compatibility ([Magicians thread p.11](https://ethereum-magicians.org/t/erc-6551-non-fungible-token-bound-accounts/13030?page=11)). Each account is an ERC-1967 proxy its owner may upgrade only to implementations Tokenbound's Guardian marks trusted, because `AccountV3Upgradable._authorizeUpgrade` checks `guardian.isTrustedImplementation` before it checks the caller, and the Guardian is `Ownable2Step` with no timelock; Runic inherits that trust and does not control it ([AccountV3Upgradable.sol](https://raw.githubusercontent.com/tokenbound/contracts/main/src/AccountV3Upgradable.sol); [AccountGuardian.sol](https://raw.githubusercontent.com/tokenbound/contracts/main/src/AccountGuardian.sol)). Selling a character sells its account and everything in it, so from stage 4 a listing must lock the account (Tokenbound `lock()`, up to 365 days) or commit its contents the way Chonks does. The onramp's KYC and minimums sit at the exact point where the funnel is thinnest, which is why the price belongs at the village gate and not at sign-up.

## Stage 2: dynamic metadata (candidate 2)

**Goal.** The character token's image and traits show the equipped kit, verifiably, without touching the tick.

**What the player sees.** The Looking Slate: their likeness on marketplaces and in the client wears what they wear, updated when they log out or close the bank, not when they blink.

**What changes in Runic.**

- *Metadata service (new).* Reads the 14 equipment slots from the validator's latest validated snapshot (the validator is the sole writer of saves, so it is the correct source) and serves JSON with a pluggable image.
- *Signed appearance.* The server signs an EIP-712 struct `(tokenId, slots[14], nonce, timestamp)` with a published key, serves the signature with the JSON, and writes `keccak256(appearance)` into the character charter (one SSTORE, about 20,000 gas) so anyone can check the served JSON against the commitment. EAS on Base, predeployed at `0x4200...0021`, is the alternative schema and timestamping layer ([Base contracts](https://docs.base.org/base-chain/network-information/base-contracts)).
- *Debounce.* `MetadataUpdate(tokenId)` is emitted on logout, bank close or every N minutes. 1kx's survey is right that event-per-change "is not feasible if the changes are recurring," and an OSRS player re-equips dozens of times a session ([1kx](https://1kx.capital/writing/exploring-the-design-space-for-dynamic-nfts)).
- *Renderer.* `tokenURI` is wired to a swappable `IRenderer` from day one, the Nouns and Chonks pattern. The stage 2 renderer returns the off-chain URL; a later renderer reads on-chain traits without changing a token id; the swap emits `BatchMetadataUpdate(0, type(uint256).max)` once ([nouns-tech descriptor-v2](https://github.com/nounsDAO/nouns-tech/blob/main/descriptor-v2/README.md); [chonks.xyz contracts](https://www.chonks.xyz/smart-contracts)).

**On chain, on Base.** The appearance hash and the two pointers on `CharacterToken`; `Renderer` v1 as a stone. ERC-4906 is Final and OpenSea honors it ([EIP-4906](https://eips.ethereum.org/EIPS/eip-4906); [OpenSea updating metadata](https://docs.opensea.io/docs/updating-metadata)). ERC-7496 Dynamic Traits (one `bytes32` key per slot) is the right on-chain trait layer later, but it is Draft and OpenSea says "Dynamic Traits are not yet available on OS2," so it is a later amendment to the charter, not this stage ([EIP-7496](https://eips.ethereum.org/EIPS/eip-7496); [OpenSea Dynamic Traits](https://docs.opensea.io/docs/dynamic-traits)). Fully on-chain pixel rendering (Nouns' RLE plus palette in SSTORE2 at about 200 gas per byte) is viable for OSRS-style sprites but is a vanity cost until items are on chain ([Art Blocks onchain storage](https://abx.docs.artblocks.io/docs/protocol/onchain-storage)).

**Cost.** One update transaction is about the Base median, $0.004; at one update per player per session this is cents per hour. OpenSea's cache can take hours to refresh and OpenSea publishes no latency numbers, so do not promise real-time marketplace images ([ENS support](https://support.ens.domains/en/articles/8874781-third-party-sites-refresh-metadata)).

**Done when.** OpenSea shows the equipped kit within an hour of logout; anyone can verify the served JSON against the on-chain hash and the published key.

**Risks.** The external audience is thinning: Magic Eden closed its EVM marketplaces on 2026-03-09, Reservoir shut on 2025-10-15, Nifty Gateway is gone, so the slate is read by OpenSea and Runic's own client ([Cointelegraph on Magic Eden](https://regional-front.cointelegraph.com/news/magic-eden-winds-down-evm-bitcoin-nft-markets-to-focus-on-gambling); [Cointelegraph on Reservoir](https://cointelegraph.com/news/reservoir-nft-infrastructure-coinbase-metamask-funding)).

## Stage 3: verifiable sessions (candidate 7, absorbing 9 and the commitment half of 8)

**Goal.** Fights, and later any bounded session, settle as replayable sessions whose outcome anyone can dispute and a proof can decide. This is the stage that makes stages 1, 2 and 4 trust-minimized rather than trust-the-server.

**What the player sees.** The Dueling Ring. Fights feel identical to today. Loot and rating from a session carry a "pending" badge until a challenge window of minutes to hours closes.

**What changes in Runic.**

- *Sessions.* `kit-session`'s `Minigame` trait already has the shape: a pure step function over one-byte inputs at its own clock, played by the client, replayed by the server, which refuses a claimed score the replay does not reach. Fights are promoted to that shape: a fight starts at a known state root, all inputs are journaled, and at the end the server posts `(startRoot, endRoot, journalHash, DA pointer, beacon rounds used)`.
- *Vesting.* `kit-items` gains a vesting state for session rewards, released when the window closes without a challenge or when a proof settles it.
- *Guest program.* `replay(prevRoot, journalSlice, seeds) -> newRoot` compiled from `kit-sim` (already `no_std` and wasm-targeted) for SP1 or RISC Zero. The world secret is never inside the guest, which is why stage 0's seed swap is a hard prerequisite.
- *Dispute path.* A challenger, or the server defending, buys a proof from a proof market and submits it to the verifier on Base. Verification is bought, not built: Optimism's original fault proofs took a dedicated six-person team and Cartesi's Dave dispute system is still shipping alphas in 2026 ([Optimism Kona docs](https://docs.optimism.io/rust/kona/intro/overview); [Cartesi Dave](https://www.github.com/cartesi/dave)).
- *Data availability.* The disputed journal slice is posted to Ethereum blobs only when a challenge is opened; 18-day blob retention covers windows of hours.

**On chain, on Base.**

- `SessionRoots`, a stone: append-only session records with the window and status.
- `ReplayVerifier`, a stone per guest image id, calling the RISC Zero verifier router that is deployed on Base; Groth16 verification is 210,000 to 300,000 gas, cents ([RISC Zero verifier contracts](https://dev.risczero.com/api/blockchain-integration/contracts/verifier)).

**Cost.** Proving a single fight of a few hundred ticks is cents on Boundless; proving the whole world continuously is the $2.40 to $24 per world-hour range, unmeasured. SP1 Hypercube proves 99.7% of Ethereum blocks in under 12 s on 16 RTX 5090s and OpenVM 2.0 reports p99 7.9 s, so a 1 ms native tick is far below what one consumer GPU can prove continuously, while a 10 ms tick is uncertain without measurement ([Succinct](https://blog.succinct.xyz/real-time-proving-16-gpus/); [Axiom](https://axiom.xyz/blog/openvm-2-production)).

**Precedents.** Every shipped fully on-chain game slowed its clock to the chain: Sky Strife ran 15 s turns, Pirate Nation's Combat v2 became a turn-based card game, Loot Survivor is one transaction per action ([Lattice Sky Strife rules](https://latticexyz.notion.site/Rules-Mechanics-8a7d88fb1bf648d780b7a1df713ae5fb); [Starknet blog](https://www.starknet.io/blog/onchain-gaming/loot-survivor-and-influence-fully-onchain-games-on-starknet/)). The optimistic-with-zk-on-dispute pattern is in production as a rollup design: Celo moved its mainnet to it (OP Succinct Lite on SP1 Hypercube) in May 2026 and Fluent launched on it in April 2026 ([Celo forum](https://forum.celo.org/t/op-succinct-sp1-hypercube-upgrade-live-on-celo-mainnet/13349); [L2BEAT Fluent](https://l2beat.com/layer2s/projects/fluent)). A 6.4-day BoLD window is for bridges, not games ([Arbitrum BoLD docs](https://docs.arbitrum.io/how-arbitrum-works/bold/gentle-introduction)).

**Done when.** A disputed fight is settled end to end by proof on Base Sepolia; cycles per tick are measured and the proving budget is known.

**Risks.** Cycles per tick unknown; prover market availability during a window; the challenge window as product UX; the guest must be byte-identical to the server build (same pack hash, same engine version, both named in the epoch record).

## Stage 4: exported items into the character account (candidate 3)

**Goal.** Items leave the bank as tokens into the stage 1 account and come back by burning. Decided 2026-10-29: exports land in the character's account, never in the wallet, so a character and its exported gear are one sellable thing once the charter unlocks transfers.

**What the player sees.** The Guild Vault. A bank action, "strike into a deed," takes an item out of the bank and out of play; the item then shows in the character's account on Basescan and on OpenSea. "Bring back" burns the token and returns the item with the same stats.

**What changes in Runic.**

- *Live inventory stays server state.* 28 slots, a bank with tabs and placeholders, 14 equipment slots with charges, per-instance state only on quantity-1 items, stackables up to `MAX_STACK`, noted items, and `TradeManager` escrow swaps all move every tick. A token-bound account cannot be the live inventory: measured ERC-721 transfers run about 47,000 to 52,000 gas each, so a 28-slot move is 1.3 to 1.5M gas as ERC-721 or about 0.5M as one ERC-1155 batch, and an account has no on-chain enumeration of its contents ([OpenZeppelin forum, EIP-6670 benchmark](https://forum.openzeppelin.com/t/discussion-for-eip6670-batched-transfers-for-erc721/35181); [EIP-6551](https://eips.ethereum.org/EIPS/eip-6551)).
- *Assets port.* Gains the export/import boundary at the bank (the bank, not the inventory, because bank operations are already slow deliberate actions). Export: the server burns the item in state as a journaled intent and signs an EIP-712 voucher naming the item record, the character's account and a nonce; the player's wallet submits the mint with that voucher, gas sponsored, and the item contract checks the server's signature and the nonce. The server never submits. Import: the player burns the token from the account; the server sees the burn, reads chain state as truth, and recreates the item from its on-chain record. Exported items are inert in-game.
- *Item record.* ENG-84's deferred per-instance metadata becomes the on-chain record: charges, degradation, tags.
- *Who signs.* Every transaction after the voucher is the player's. The Privy embedded wallet is the account's owner, so it can call `execute` on the account directly with Privy's EIP-7702 sponsorship paying the gas; or the account itself is the ERC-4337 sender, since Tokenbound's `AccountV3` accepts the EntryPoint as an executor and validates the owner's signature on the user operation, with the CDP paymaster paying and a bundler submitting; or the owner signs a Seaport order that the account validates through ERC-1271, which accepts the owner's ECDSA signature ([AccountV3.sol](https://raw.githubusercontent.com/tokenbound/contracts/main/src/AccountV3.sol)). Nothing of Runic's is in any of those paths, and none of it touches the tick: the server reads Transfer events and treats chain state as truth at import. If Runic ever needs to act for a player, it does so through Privy session signers, which the player approves in a Privy modal, which policies scope, which the player can revoke, and which never expose the key to Runic ([Privy session signers](https://docs.privy.io/wallets/using-wallets/session-signers/configure-session-signers)). Gas is covered by Privy's native EIP-7702 sponsorship on Base, which keeps the wallet address unchanged, and the CDP paymaster at gas plus 7% with up to $15K in credits ([Privy gas overview](https://docs.privy.io/wallets/gas-and-asset-management/gas/overview); [CDP Paymaster](https://docs.cdp.coinbase.com/paymaster/introduction/welcome)). ERC-4337 overhead was measured at about 88,000 gas over a plain transfer on an OP Stack chain, which is why 7702 is the default ([Ambire](https://blog.ambire.com/erc-4337-gas-overhead-analysis/)).

**On chain, on Base.**

- `Items721`, a charter: unique items carrying charges and tags.
- `Items1155`, a charter: stackables, or callback-free ERC-6909 if it wins ([EIP-6909](https://eips.ethereum.org/EIPS/eip-6909)).
- Both with a voucher-checked mint (the server's EIP-712 signature, a nonce, the account as recipient), an owner burn, and a transfer-validator pointer for later rules (venue gating, royalties). Game rules about items live here, never in the account implementation, so the canonical Tokenbound proxy is enough and Runic never needs a custom account.

**Cost.** A mint or burn is tens of thousands of gas, cents on Base, sponsored.

**Precedents.** Chonks keeps equip state in `ChonksMain` (one slot per category, so rendering never enumerates the backpack), commits the backpack's trait list into each body listing, reverts `TraitIdsChangedSinceListingRelist` at purchase, and built its own marketplace because "leading marketplaces don't support the functionality we needed" ([Sourcify ChonksMain](https://sourcify.dev/server/v2/contract/8453/0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9?fields=sources,compilation); [chonks.xyz](https://www.chonks.xyz/)). Lens shipped 6551 in v2 and dropped NFT-based identity in v3 in November 2024; Pirate Nation never used accounts at all ([lens.xyz](https://lens.xyz/news/introducing-the-new-lens); [Pirate Nation docs](https://docs.piratenation.game/learn/about-our-tech.md)). These are the reservations carried as risks, not reasons to skip.

**Done when.** An item exported from the bank appears in the character account and re-imports with identical stats; a replay of the journal shows no duplicate; the dupe test passes under a dropped voucher, a simulated failed mint and a simulated failed burn.

**Risks.** Dupe risk lives at exactly this boundary, and the Ronin incidents show it is key management and upgrade scripts, not matching logic, that get exploited ([Cointelegraph on Ronin 2024](https://cointelegraph.com/news/ronin-bridge-hack-upgrade-script-verichains)). Trustless exit requires item contracts whose transfer hooks never depend on a live game contract and equip state the holder can clear alone. Tokenbound's `lock()` (up to 365 days) is the listing-time anti-drain tool and `setPermissions` is an unscoped, non-expiring grant; both are inherited behavior.

## Stage 5: the item market at the stall (candidate 4)

**Goal.** Exported items trade through an in-world stall whose settlement is a Seaport order on Base, and the Grand Exchange, which exists only as parity notes today, is modelled as a per-tick batch auction.

**What the player sees.** The Market Stall. A listing is placed at a stall tile; a buyer must be standing there to take it; the Grand Exchange rests offers and clears once per tick at one price per item, as in OSRS.

**What changes in Runic.**

- *Orders.* The seller's key signs a Seaport order from the character's account, validated through the account's ERC-1271; the buyer's wallet fills it, gas sponsored. Runic submits nothing.
- *Zone.* A game-owned Seaport zone validates at fill a server-signed presence voucher for the buyer's character at the stall tile (or a stage 8 attestation) and that item traits (charges, degradation) match through SIP-15 trait pinning, which exists to stop trait-change front-running ([SIP-15](https://raw.githubusercontent.com/ProjectOpenSea/SIPs/main/SIPS/sip-15.md)). For a character-plus-gear sale the zone also checks that the account's contents match the list committed when the order was signed, Chonks' `encodedTraitIds` check, so the purse cannot be drained between listing and fill.
- *Escrow.* The existing `TradeManager` (escrow inside the tick, one-call swap, journaled) stays the in-tick model; the chain leg is the subset of items that are tokens.
- *Grand Exchange.* Player-signed offers rest in game state; clearing is a per-tick uniform-price batch that any keeper may submit with older-offer-sets-price tiebreak, 4-hour buy limits and the 2% tax capped at 5M since 2025-05-29, which reproduces OSRS semantics while removing intra-tick front-running and bounding gas to one settlement per item per tick ([OSRS Wiki](https://oldschool.runescape.wiki/w/Grand_Exchange); [ETHCC Gnosis talk](https://ethcc.io/archives/gnosis-protocol-v2-fighting-the-mev-crisis-with-batch-auctions-one-cow-at-a-time)).

**On chain, on Base.** Seaport 1.6, the only general NFT settlement protocol still broadly alive on EVM, canonical on Base ([OpenSea Seaport docs](https://docs.opensea.io/docs/seaport)); `StallZone`, a stone, versioned; optionally `BatchAuction`, a stone that holds funds in flight.

**Cost.** One fill transaction per trade and one settlement per item per tick for the exchange, cents each.

**Done when.** A listing at the stall fills only when the buyer's character is present and the pinned traits match; a character-plus-gear sale settles atomically in Runic's own market with the account locked for the listing.

**Risks.** The consideration side. Gold stays server state (stage 9), so a fill is item-for-item or item-for-ETH/USDC, and the latter imports real-money pricing, which Jagex banned outright in September 2026 because it "lets outside money steer the in-game economy" ([MassivelyOP](https://massivelyop.com/2026/09/15/old-school-runescape-takes-a-zero-tolerance-stance-on-crypto-fueled-market-manipulation/)). Wash trading is only a problem if rewards are paid on volume (LooksRare and X2Y2 ran 85 to 95% wash versus about 2.35% on OpenSea), so none are ([Cointelegraph Magazine](https://cointelegraph.com/magazine/4-out-of-10-nft-sales-are-fake-learn-to-spot-the-signs-of-wash-trading)). OpenSea's OS2 fee is reported at 0.5%, so an in-world tax above a few percent pushes trade off-world unless items are venue-gated. Generic marketplaces will neither show nor protect account contents, so character-plus-gear sales need Runic's own market ([OpenSea Learn](https://opensea.io/learn/token/what-is-erc-6551)).

## Stage 6: location deeds (candidate 10)

**Goal.** A player can own or lease a location and fill it with decorations, with the deed on Base and the contents as signed content state, never gas per decoration.

**What the player sees.** The Deed Office. Buy a plot, decorate it in Studio, and the change appears in the world at the next epoch. Rent it out with an expiry.

**What changes in Runic.**

- *Studio.* Edits rooms and objects already; a location's decorations become a content-pack delta for that location.
- *Signing.* The owner (or an ERC-4907 `user` with expiry) signs the delta with the embedded wallet; the server verifies the signature against `ownerOf`/`userOf`, anchors the delta hash through the stage 0 epoch record, and loads it at the next epoch through the existing `operator upgrade` path.
- *Zone rules.* The QuickJS fuel budget and build-pack's rejection of module-scope state sandbox what a location can run; the enclosing area's rules veto what can be attached, the pattern DUST used with a 1,000,000-gas cap on hostile programs ([DUST programs](https://raw.githubusercontent.com/dustproject/dust/main/docs/pages/programs/index.md)).
- *World design.* No free teleport everywhere, so location has value.

**On chain, on Base.** `Deeds`, a charter: ERC-721 plots with ERC-4907 leases (Final, automatic expiry, but the owner can revoke at will, which is why Decentraland escrows rent) ([EIP-4907](https://eips.ethereum.org/EIPS/eip-4907)). A plot may later get its own ERC-6551 account for decorations that are themselves tokens.

**Cost.** Zero gas per decoration; the delta hash rides on the stage 0 anchor. If a decoration were ever written on chain it is one SSTORE-class write plus an L1 data fee, about $0.001 to $0.005, fine for furniture and wrong for anything per tick.

**Precedents.** Every surviving land platform keeps the deed on chain and the contents off chain. Decentraland scene deploys are a free signature to content-addressed servers with 15 MB per parcel, with owner, operator and tenant roles for rentals ([Decentraland publishing](https://docs.decentraland.org/creator/development-guide/sdk7/publishing/); [Decentraland rentals](https://docs.decentraland.org/marketplace/rentals.md)). Sandbox cut about half its staff in August 2025 with SAND down 96.6% from peak; Otherside's land economy is still pre-deployment as of September 2026 ([ForkLog on Sandbox](https://forklog.com/en/the-sandbox-restructures-cuts-half-of-workforce-and-appoints-new-ceo/amp); [BlockchainGamer on Otherside](https://www.blockchaingamer.biz/news/42894/yuga-labs-teases-otherside-resource-economy/)). Decentraland LAND fell 75% from peak with free teleportation blamed, yet it is the only one with growing usage in 2026 because decorating never cost gas ([Naavik](https://naavik.co/deep-dives/decentraland-ghost-town/); [TNW](https://thenextweb.com/news/decentraland-epic-games-store-mobile-launch)).

**Done when.** A player buys a plot, decorates it in Studio, and the change appears at the next epoch with its hash in the epoch record; a lease expires on its own.

**Risks.** Land speculation without in-world reasons to be somewhere; lease revocation; plots as a second thing players hold, which is why the deed contract is a charter.

## Stage 7: the content registry (candidate 11)

**Goal.** Players and tools can create items, NPCs and mobs through an AI authoring pipeline, with provenance and a spam bond on Base and balance enforced by the engine, cosmetics first.

**What the player sees.** The Scriptorium. Describe an item; it is drafted, checked, listed for a window, and appears in the world at the next epoch if nobody successfully challenges it.

**What changes in Runic.**

- *Pipeline.* Generator emits TypeScript components; deterministic compile; automated checks (schema, stat-budget envelope, determinism replay in the Rust engine, moderation of names and art); bonded listing; epoch upgrade. Packs are already versioned and hashed, `operator upgrade` installs a pack at a tick boundary as a new epoch, the journal records which pack ran, and build-pack rejects module-scope state so a fresh sandbox is deterministic.
- *Scope.* Cosmetics and decorations first; functional items and mobs behind a balance envelope. Parallel's Colony: Survival (global launch 2026-09-03) ships a Fabricator that turns typed descriptions into cosmetic weapons and helmets while functional weapons go through normal crafting ([BlockchainGamer on Colony](https://www.blockchaingamer.biz/?p=42884)).

**On chain, on Base.** `ContentRegistry`, a stone, with MUD's namespace shape (anyone claims a namespace, only the namespace owner publishes under it, root stays owner-only) and Kleros Curate's bonded optimistic listing (submitter stakes, anyone challenges with a deposit during a window, unchallenged entries are accepted, the loser pays) ([WorldRegistrationSystem.sol](https://raw.githubusercontent.com/latticexyz/mud/main/packages/world/src/modules/init/implementations/WorldRegistrationSystem.sol); [MUD extending a world](https://mud.dev/guides/extending-a-world); [Kleros Curate](https://docs.kleros.io/products/curate)). ERC-7007 (Final) gives the provenance schema for AI-generated content (`prompt`, `aigc_data`, `proof_type`); Story Protocol's programmable license terms apply if items remix other creators' IP, though its fee defaults are unverified ([EIP-7007](https://eips.ethereum.org/EIPS/eip-7007); [Story PIL terms](https://docs.story.foundation/concepts/programmable-ip-license/pil-terms)).

**Cost.** One listing transaction per pack plus the bond, returned if unchallenged.

**Precedents.** Loot's open derivative ecosystem produced 80 derivatives in weeks and then attention collapsed; Roblox pays out more than $1.5B per year through a 30% marketplace take with human plus automated moderation ([Kerman Kohli on Loot](https://kermankohli.substack.com/p/whats-up-with-loot); [Roblox newsroom](https://about.roblox.com/newsroom/2026/04/roblox-fuels-high-fidelity-games-over-18-players-increases-qualifying-devex-rate-42)).

**Done when.** A third party publishes a cosmetic pack hash under a namespace, it survives the window, and the next epoch loads it.

**Risks.** Balance is the actual risk and neither the chain nor the sandbox contributes to it; moderation load; bond sizing.

## Stage 8: zone presence (candidate 6, reframed)

**Goal.** An outside contract can learn that a character is in a zone (a guild hall that charges rent, a dungeon that mints a completion badge) without the zone ever holding the character.

**What the player sees.** Waystones at zone boundaries. Nothing else.

**What changes in Runic.** The server signs an EAS attestation when a character crosses a zone boundary, using the EAS predeploy on Base. The alternative, a Merkle proof of one player's position against the players area root, needs the area root restructured as a tree over entities, because today's roots are flat SHA-256 over each serialized area; the attestation path avoids that engine change.

**On chain, on Base.** An EAS schema; no Runic contract.

**Cost.** One attestation per zone change, cents, only for zones with a consumer.

**Done when.** One external contract reads an attestation and acts on it.

**Risks.** Build it only when a consumer exists. The custody version was dropped: ERC-7401 nesting or moving the character into a zone's ERC-6551 account makes the zone a honeypot holding every present player's character, makes every zone change a transfer with gas and latency, shows the character as "owned by the forest" on marketplaces, and makes the player's zone public; ERC-6551 nesting also hands the zone owner root signer rights and guards only depth-1 cycles ([EIP-7401](https://eips.ethereum.org/EIPS/eip-7401); [AccountV3.sol](https://raw.githubusercontent.com/tokenbound/contracts/main/src/AccountV3.sol)). Chonks' flat rule that a body can never enter any account is the conservative answer.

## Stage 9: the gold token (candidate 5), last or never

**Goal.** If a tradeable token must exist, it is a second currency with a gated exit, never the gold players earn from drops.

**What the player sees.** The Minting Forge, which for a long time is a ledger stone that records and not a token that trades.

**What it would involve.** Coins from drops and shops stay server state and non-transferable. A separate on-chain token is minted only through a game-controlled exit with account-age and level gates, burned on re-entry, with KYC at the exit, marketed as utility only, and with liquidity in a Uniswap v4 pool on Base whose hook routes a GE-style tax to a sink and enforces per-character cooldowns ([Uniswap v4 hooks](https://docs.uniswap.org/concepts/protocol/hooks)). Pirate Nation gated new players on non-tradeable MARK until a "tradable level" before conversion to PGLD ([Bybit on Pirate Nation](https://www.bybit.com/en/learn/gamefi/what-is-pirate-nation)).

**Why last.** Every named design that let players mint gold through play and sell it ended the same way. Axie's SLP was minted about 4x faster than breeding burned it and fell 99.9% from peak; Pixels' on-chain BERRY ran at roughly 2% daily inflation and was replaced in February 2024 by an off-chain coin, with the CEO defining sustainability as "users spend more PIXEL in-game per month than the game distributes"; Proof of Play shut the Pirate Nation studio in August 2026 with PIRATE down 99.7% ([AFK Gaming](https://afkgaming.com/amp/story/blockchaingames/news/axie-infinitys-utility-currency-slp-is-down-an-astonishing-999-from-its-peak); [BlockchainGamer.biz Pixels interview](https://www.blockchaingamer.biz/?p=35334); [KuCoin](https://www.kucoin.com/news/flash/proof-of-play-shuts-down-pirate-nation-studio-open-sources-game-assets)). The legal cost is specific: FinCEN's 2019 guidance makes a publisher that plays a role in player-to-player exchange of convertible virtual currency "likely also subject to the Bank Secrecy Act," MiCA treats a transferable in-game token as a utility token at best and a game running a marketplace as a possible CASP, and the SEC's April 2025 statement says even utility tokens are securities when buyers are led to expect appreciation ([Sheppard Mullin](https://www.sheppard.com/insights/blogs/blockchain-game-developers-and-fincen-when-are-state-money-transmission-laws-applicable); [Blockchain Game Alliance on MiCA](https://blockchaingamealliance.net/mica-gaming-in-web3/); [Cointelegraph on SEC 2025](https://cointelegraph.com/explained/secs-2025-guidance-what-tokens-are-and-arent-securities/)). Games that pay tokens gate claims behind KYC and geo-blocks ([DappRadar](https://dappradar.com/blog/crazy-defense-heroes-now-requires-kyc-for-tower-reward-claiming); [Decrypt](https://decrypt.co/212500/gas-hero-nfts-top-charts-but-stepn-maker-game-blocked-us/)). OSRS gold's design value is that it is non-convertible; the moment it trades, every bot farm has a cash-out and every drop table is a loot box with monetary value, which is the trigger for gambling regimes ([Xiao, UK parliamentary evidence](https://committees.parliament.uk/writtenevidence/113553/html/)).

**Done when.** Never, until stages 5 and 6 have shown real in-world spend and a legal budget exists.

## Dropped

**Chat text on chain (candidate 8).** The journal already contains every chat line as a journaled intent, so chat is committed the moment stage 0 posts; only the text is at issue. No game puts text on chain. XMTP, Farcaster, Push and Waku store messages off chain and anchor identity on chain; Farcaster rents storage at $7 per unit per year for 5,000 casts and prunes the oldest ([Farcaster docs](https://docs.farcaster.xyz/learn/what-is-farcaster/messages)). The one pure on-chain chat found, OnChat on Base, charges about 0.00001 to 0.00003 ETH per message and cannot delete anything ([OnChat listing](https://www.skillsdirectory.com/skills/dvcrn-onchat)). CNIL says erasure is technically impossible once data is on chain, and the EDPB's April 2025 guidelines recommend avoiding on-chain personal data, with hash-on-chain plus a mutable off-chain store as the endorsed pattern ([PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC9440070); [SecurePrivacy on EDPB](https://secureprivacy.ai/blog/blockchain-immutability-vs-gdpr-article-17-right-to-be-forgotten)). Stage 0 hashes chat-kind records before any slice reaches blobs.

**Per-move position writes (candidate 9).** Every tile position is already committed in the world area root every tick. DUST, the maximal version with positions in tables and movement as transactions, is the project whose chain shuts down on 2026-12-31 ([DUST data model](https://raw.githubusercontent.com/dustproject/dust/main/docs/pages/data-model.md); [dustproject.org](https://dustproject.org/)). Per-move writes on any OP Stack chain are dominated by the L1 data fee, and a 600 ms tick with 2,047 players is thousands of writes per second ([OP docs fees](https://docs.optimism.io/stack/transactions/fees)). Dark Forest's hashed-coordinate alternative never reached mainnet "due to the great expense of verifying ZK-SNARK proofs" ([Aztec forum RFP](https://forum.aztec.network/t/request-for-grant-proposals-dark-forest-on-aztec-up-to-75-000/8253)).

**Custody of the character by a zone (candidate 6 as written).** See stage 8.

## Base: what each stage uses

Base is the chain. The dependencies, by stage, all already deployed:

| Dependency | Used by | Status on Base |
|---|---|---|
| Privy native EIP-7702 gas sponsorship (same wallet address before and after) | 1, 4, 5, 6 | Live ([Privy gas overview](https://docs.privy.io/wallets/gas-and-asset-management/gas/overview)) |
| Privy funding: card, Apple Pay, Google Pay to USDC on Base (Stripe in the US and EU, Meld elsewhere) | 1 | Live; fees and KYC are the provider's ([Privy card onramps](https://docs.privy.io/wallets/funding/fiat-onramp)) |
| Privy plans: free to 499 MAU, $299 to 2,499, $499 to 9,999, then $2,000 base plus $0.05 per MAU; 50K signatures free, then $0.01 | all | An MAU is any authenticated session in 30 days ([Privy pricing](https://www.privy.io/pricing)) |
| CDP paymaster, gas plus 7%, up to $15K credits | 4, 5, 6 | Base-only ([CDP Paymaster](https://docs.cdp.coinbase.com/paymaster/introduction/welcome)) |
| EAS and SchemaRegistry predeploys at `0x4200...0021` and `0x4200...0020` | 2, 8 | Predeploy ([Base contracts](https://docs.base.org/base-chain/network-information/base-contracts)) |
| ERC-6551 registry, Tokenbound AccountProxy and implementation | 1, 4 | Canonical addresses ([Tokenbound deployments](https://docs.tokenbound.org/contracts/deployments)) |
| RISC Zero verifier router | 3 | Deployed ([RISC Zero verifier contracts](https://dev.risczero.com/api/blockchain-integration/contracts/verifier)) |
| Seaport 1.6 | 5 | Canonical ([OpenSea Seaport docs](https://docs.opensea.io/docs/seaport)) |
| Coinbase Verifications attestations | 1 (optional) | About 634,000 ([base.easscan.org](https://base.easscan.org/schema/view/0xf8b05c79f090979bf4a80270aba232dff11a10d9ca55c4f88de95317970f0de9)) |
| Flashblocks, 200 ms pre-confirmations with a `pending` RPC tag | 5 | Live, 300 to 500 ms click-to-preconfirm ([Base Flashblocks FAQ](https://docs.base.org/base-chain/flashblocks/faq.md); [Chainstack](https://docs.chainstack.com/docs/flashblocks-on-base.md)) |
| Precedent: Chonks, the same registry call and Tokenbound addresses at mint, verified source | 1, 2, 4, 5 | 80,000 mints in a day; setters frozen since 2025-12 ([Sourcify ChonksMain](https://sourcify.dev/server/v2/contract/8453/0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9?fields=sources,compilation)) |

The median Base transaction fee was $0.0016 in 2026 Q1 ([arXiv 2606.22206](https://arxiv.org/html/2606.22206v1)). Runic will not run a chain of its own: Proof of Play paid about $60,000 per month per chain and shut both, and the operators who closed say list prices understate the real cost by an order of magnitude ([Conduit case study](https://www.conduit.xyz/blog/conduit-proof-of-play); [BlockchainGamerBiz](https://www.blockchaingamer.biz/amp/news/42740/proof-of-play-shuts-down/)). For data availability of disputed session slices, Ethereum blobs are posted only when a dispute window requires it; 18-day retention covers windows of hours.

## Precedent: Chonks, read from the verified source

Chonks (Base, December 2024, 80,000 mints in a day) is the closest shipped precedent, so its verified source was read on 2026-10-29: `ChonksMain` at `0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9`, `ChonkTraits` at `0x6b8f34e0559aa9a5507e74ad93374d9745cdbf09`, and `ChonksMarket`, all Solidity 0.8.22 ([Sourcify, ChonksMain sources](https://sourcify.dev/server/v2/contract/8453/0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9?fields=sources,compilation); [file tree on codeslaw](https://www.codeslaw.app/contracts/base/0xac6c36f8364b72566bcf6f6625cc6d4feab7ecdb?tab=dependencies)).

**Where Chonks is this design already.**

1. *The mint is the stage 1 mint.* `_mintInternal` calls `_mint`, then `REGISTRY.createAccount(ACCOUNT_PROXY, 0, 8453, address(this), tokenId)`, then `IAccountProxy(account).initialize(ACCOUNT_IMPLEMENTATION)`, with the registry, the Tokenbound `AccountProxy` and the `AccountV3` implementation hard-coded as the same three constants stage 1 uses. The only difference is that `FirstReleaseDataMinter.safeMintMany` mints four to seven traits into the new account in the same transaction; stage 1 mints it empty.
2. *Traits are the stage 2 and stage 4 shape.* `ChonkTraits` is a second ERC-721 whose `_beforeTokenTransfer` reverts `NotATBA` unless the recipient is a Chonk's account and `CantTransferEquipped` while the trait is equipped. Equip state lives on the body contract, one slot per category, behind `onlyChonkOwner`.
3. *The listing commits the account's contents.* A body offer stores `encodedTraitIds` at listing time and `buyChonk` reverts `TraitIdsChangedSinceListingRelist` if the account's trait set changed, which is the stage 1 risk ("selling a character sells its purse") solved the way stage 5's zone does it.
4. *The owner's wallet signs everything.* There is no server key anywhere. Market functions are documented as called by the EOA that owns the Chonk, and the account approves the market through its own `execute` (`TBANeedsToApproveMarketplace`). A Privy embedded wallet under EIP-7702 sponsorship calls these unchanged, since the address is the same.
5. *A sale cleans the account.* The body's transfer hook refuses transfers into any Chonk's account (`CantTransferToTBAs`), deletes offers and bids, and invalidates per-token operator approvals on the body and on every trait it holds. Stage 1's equivalent is the Transfer listener ending the session plus ERC-1271 orders expiring when the owner changes.

**Where this design diverges, on purpose.**

- *Upgradeability.* Chonks has no proxies. The body contract is also its directory: `setTraitsContract`, `setMarketplace`, `setMainRenderer2D`, `setMainRenderer3D`, `setFirstReleaseDataMinter` and `setChonkEquipHelper` are owner setters that revert `Timelocked` once `block.timestamp > deploymentTime + 365 days`, so everything froze in December 2025. That is the "all stones, then freeze" end of the spectrum. The stones-and-charters rule below keeps the three player-held contracts amendable behind a 48-hour timelock because stages 2 through 6 each add behaviour to a token players already hold.
- *The market.* Chonks wrote a 27 KB fixed-price offer and bid market in ETH with escrowed bids, a 2.5% fee paid inside the market, an owner pause and a one-way `revokePausability`, because "leading marketplaces don't support the functionality we needed" ([OpenSea collection page](https://opensea.io/collection/chonks)). Stage 5 gets the same atomic body-plus-contents guarantee from a Seaport 1.6 zone that checks the commitment, and writes no market.
- *Royalty.* Neither Chonks token implements ERC-2981; the royalty exists only inside `ChonksMarket`, so a sale on OpenSea pays nothing. The character charter carries ERC-2981 from day one.
- *Transfer cost.* Both Chonks tokens are `ERC721Enumerable`, and the body's transfer hook loops over every trait in the account with two market calls each, so a sale costs gas proportional to the backpack. With no on-chain order book the character's hook stays constant.
- *Payment and gas.* Chonks was a 24-hour ETH open edition with Merkle allowlists for bonus traits and minter-paid gas. Stage 1 is USDC through Privy funding with sponsored gas.

**Borrowed into this design.** The committed-contents check at fill (stage 5 zone) and the rule that a character can never be transferred into another character's account (stage 1 charter). Both are now stated in their stages.

## Stones and charters: which contracts are upgradeable, and why

Every stage after the first must be reachable without redeploying anything a player holds, so each contract is classified up front as a *stone* (immutable; replaced by deploying a new one and re-pointing the Directory) or a *charter* (a UUPS proxy whose address is permanent and whose code the council can amend after a posted notice). The rule: **a contract gets a proxy only when its address is something other contracts or players hold; everything else is immutable.** Three contracts pass that test, and the character token passes it hardest, because an ERC-6551 account address is derived from the token contract's address, so redeploying the character contract would move every character's account and everything inside it ([EIP-6551](https://eips.ethereum.org/EIPS/eip-6551)).

UUPS over transparent proxies: OpenZeppelin's 5.x recommendation has shifted to UUPS as lighter and more versatile; the upgrade logic lives in the implementation behind `_authorizeUpgrade`, `upgradeToAndCall` checks the new implementation's ERC-1822 `proxiableUUID` so a careless upgrade cannot brick the proxy, and ERC-7201 namespaced storage (the default in contracts-upgradeable 5.0 and later) replaces storage gaps ([OpenZeppelin proxies](https://docs.openzeppelin.com/contracts/5.x/api/proxy); [writing upgradeable contracts](https://docs.openzeppelin.com/upgrades-plugins/writing-upgradeable)). Implementations call `_disableInitializers` in their constructor, never use `selfdestruct` or `delegatecall`, and are validated with the upgrades plugin before every amendment.

| Contract | Stage | Kind | Why, and what an amendment may change |
|---|---|---|---|
| Character token (ERC-721, ERC-2981, ERC-4906) | 1 | **Charter (UUPS)** | Its address is an input to every token-bound account address, so it can never move. Transfers and royalties are there from day one. Expected amendments: ERC-7496 trait storage (Draft today, not on OS2), a transfer-validator hook that locks a listed account, delegation. Renderer address and appearance-signer key are plain pointers, changed without an amendment. |
| Items (ERC-721 uniques; ERC-1155 or ERC-6909 stacks) | 4 | **Charter (UUPS)** | Held inside character accounts and listed on markets by address. Expected amendments: transfer-validator pointer, voucher schema, per-instance record schema, royalties, a second standard if ERC-6909 wins. New item kinds are new ids, not amendments. |
| Deeds (ERC-721, ERC-4907 leases) | 6 | **Charter (UUPS)** | Held by players; a plot may get its own ERC-6551 account for decorations, which binds the deed address exactly as the character address is bound. Expected amendments: lease terms, manifest schema, zoning rules. |
| Token-bound accounts (ERC-6551 registry, Tokenbound AccountProxy, AccountV3) | 1 | Theirs | Not Runic's to amend. The registry is immutable at a Nick's-factory address. Each account is driven by the player's key (direct `execute`, ERC-4337 with a paymaster, or ERC-1271 orders) and is an ERC-1967 proxy its owner may upgrade only to Guardian-trusted implementations. Runic uses the canonical proxy so wallets and markets recognise the account, and keeps every game rule in the item contract, never in the account. |
| Anchor log | 0 | Stone | Append-only evidence; an upgradeable evidence log is not evidence. A new format is a new contract, and each epoch record names which one it was posted to. |
| Session roots, replay verifiers | 3 | Stone | A verifier must be auditable as a fixed artifact; a new guest program is a new image id and a new verifier entry. The RISC Zero router beneath is theirs, upgradeable by RISC Zero behind a timelock. |
| Renderer, appearance signer | 2 | Stone | Swapped by one pointer write on the character charter plus one `BatchMetadataUpdate`. Changes often, so it must never require an amendment. |
| Seaport zone, batch auction | 5 | Stone | Seaport 1.6 is immutable; zones are versioned. The batch auction holds funds in flight, so replacing it needs a drain window, which is a migration, not an upgrade. |
| Content registry | 7 | Stone | Bonded optimistic listing; old and new registries coexist while packs migrate. |
| Directory | 0 | Stone, owned | Name-to-address table the server and clients resolve through, written only by the council. It is what makes stones replaceable, so it is not itself a proxy. Each epoch record snapshots it. |
| Attestations (EAS) | 2, 8 | Theirs | Base predeploy, upgraded by Optimism with the chain. |

Governance: the three charters and the Directory answer to one Safe multisig behind an OpenZeppelin `TimelockController` with a proposed 48-hour notice, long enough to read a diff and short enough to fix a bug before a weekend; the pending amendment is the in-world notice board. Each charter keeps the documented path to end its own amendability, an upgrade to a final implementation whose `_authorizeUpgrade` always reverts, for the day the council wants a charter to become a stone. The one migration the design cannot make free: if ERC-6551, still in Review, ever changed its registry address or derivation, the character charter would be amended to point at the new registry and existing accounts would stay where they are.

## Measurements before any date

1. **zkVM cycles per tick.** Run SP1's cycle tracker over one tick of `kit-sim` at 200 players. Decides whether stage 3 proving is $2 or $24 per world-hour and whether one GPU keeps up.
2. **Compressed journal bytes per active player per tick.** Decides whether session slices go to blobs or stay in object storage and what a dispute costs to open.
3. **The stage 1 mint transaction on Base Sepolia.** Mint plus `createAccount` plus initialize, measured, so the per-player cost is a number and not a range. Measured 2026-10-30 on a Base Sepolia fork with the real registry, Tokenbound contracts and USDC: about 271,000 gas for the `mint` call, about 295,000 for the whole transaction ([docs/CONTRACTS.md](../CONTRACTS.md)).

## Conclusion

The candidate list reads the chain as the place the game happens; the evidence says the chain is the place the game is witnessed. That inversion removes the stages that killed the most projects (a tradeable gold token and a dedicated chain), collapses three others (chat, exact location, zone custody) into a single commitment the validator can emit today, and turns the ERC-6551 question from "is the player a wallet" into "the character has an empty account the player bought and drives with their own key; which items leave the bank into it." What remains is a sequence on Base where each stage is cheap enough to ship in weeks, each is reversible by swapping a renderer, a verifier or a port adapter rather than migrating tokens, and the only engine change with real design weight is the Seed port moving to a public beacon, which the determinism docs already promised.

The honest unknown is demand. Every retention post-mortem from 2025 to 2026 says the same thing: verifiability and ownership did not keep players, and the games that survived (Pixels, Loot Survivor, Gods Unchained) are hybrids that treat the chain as infrastructure ([CoinDesk](https://www.coindesk.com/markets/2026/04/23/more-than-90-of-web3-games-failed-after-usd15-billion-boom-as-gamers-never-showed-up-caladan)). "Onchain without saying so" is the right posture for that reason, and it fixes the test for each stage: if a player can only tell the stage shipped by reading Basescan, it was infrastructure and probably worth it; if they can tell because a wallet popup, a gas error or a token price appeared in the game, it was the stage to cut.
