# Contracts

The day-0 on-chain set from [the on-chain stages](reviews/onchain-stages-research.md) ("Day 0: the launch set"), a Foundry project in `contracts/`. Base Sepolia first, then Base.

| Contract | Kind | What it is |
|---|---|---|
| `CharacterToken` | Charter (UUPS proxy) | The character: an ERC-721 the player's wallet buys in USDC and can sell. The mint creates an empty Tokenbound v3 account through the canonical ERC-6551 registry in the same transaction. ERC-2981 royalties, ERC-4906 refresh events (anyone may call `refreshMetadata(tokenId)`) and a renderer pointer. A character can never be sent into, or minted by, a minted character's account or any deployed ERC-6551 account bound to this contract, initialized or not. |
| `Directory` | Stone, owned | The council's name-to-address table (`src/Names.sol`). `Anchor` reads `anchorPoster` from it; the other names record the set for verifiers. A pointer a contract holds itself, such as the token's renderer or USDC, is not listed, so the two cannot disagree. |
| `Anchor` | Stone | The Counting Stone: per world, an append-only chain of epoch records (ticks, roots, journal commitment, pack hash, and the Directory's hash at post time). Only the address the Directory names `anchorPoster` may post, and one epoch covers at most `MAX_EPOCH_TICKS` (1,000,000) and a world's first starts by `MAX_FIRST_TICK` (2^48 - 1), so no post can use up a world's ticks. |
| `RendererV1` | Stone | `tokenURI` is `{baseURI}{id}`, served by the game server. |

The council is a Safe behind an OpenZeppelin `TimelockController` with a 48-hour delay: the Safe proposes and cancels, anyone executes once the notice has passed, and only the timelock itself holds the admin role, so changing a role or the delay is a proposal that waits out the notice too. The timelock owns `CharacterToken` and the `Directory`, so every price change, pointer swap and upgrade waits out the notice.

## Commands

```sh
cd contracts
forge soldeer install          # dependencies, pinned in foundry.toml and soldeer.lock
forge test --no-match-path "test/fork/*"
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org forge test --match-path "test/fork/*"
```

`tools/check.mjs` (the pre-push hook) runs `forge fmt --check`, `forge build` and the local tests when `forge` is installed, and fails without it under CI. The fork tests run the deployment against Base Sepolia's real registry, Tokenbound contracts and Circle USDC, the only tests against the real account proxy. They skip without `BASE_SEPOLIA_RPC_URL` (and fail without it under CI); `check.mjs` runs them when it is set. The CI workflow is manual only, so nothing else runs them: run them before every deploy.

Unit tests run the real ERC-6551 registry bytecode (`test/fixtures/erc6551-registry.hex`, from Base Sepolia) at its canonical address, so account addresses are the real CREATE2 derivation.

## Deploy

1. Make the council's Safe in the Safe app on the target chain.
2. Copy `contracts/.env.example` to `contracts/.env` and fill it in. Import the deployer key once with `cast wallet import runic-deployer --interactive`.
3. Run:

```sh
cd contracts
set -a; source .env; set +a
forge script script/Deploy.s.sol --rpc-url base_sepolia --account runic-deployer --sender <deployer> --broadcast --verify
```

With `--broadcast` the script writes `<DEPLOYMENTS_DIR>/<chain id>.json` (default `contracts/deployments`, git-ignored; a game sets `DEPLOYMENTS_DIR=../games/<name>/deployments` to keep the record with the game, where the studio's admin page reads it); a dry run leaves it alone. Either way it prints the `RUNIC_*` lines for `deploy/kit-server.env` and `deploy/runic.env`.

4. Read the deployment back from the chain against the same `.env`:

```sh
forge script script/Deploy.s.sol --sig "verify()" --rpc-url base_sepolia
```

`verify` checks every role, owner, setting and Directory name, and the proxy's implementation, and fails naming the first that differs.

Before broadcasting, `check` refuses a chain other than Base, Base Sepolia or a local one, any council, USDC or Tokenbound address with no code on the chain, and on the two Base chains any USDC or Tokenbound address that is not the canonical one. On Base it also refuses a council that differs from `BASE_COUNCIL` (the operator states it twice), a delay under 48 hours, a price under 1 USDC (`MINT_PRICE_USDC` has 6 decimals), a treasury or royalty receiver with no code, and the example renderer URI. An account with code at the right address is still only as good as who controls it: run `verify` before the first mint.

## Moving to another chain or token

Each deployment numbers its tokens from 1, so the server ties its character rows to one chain and token (`characters_chain`) and refuses to boot on any other. Rows from before that binding count as Base Sepolia's. To move:

1. Stop `kit-server` and back up the database.
2. Run `kit-server operator --gamemode <id> --db <game.sqlite> clear-characters`. Accounts and saves stay, and each waits for its player's next mint; no account keeps a character until then.
3. Set `RUNIC_CHAIN_ID`, `RUNIC_RPC_URL`, `RUNIC_CHARACTER_FROM_BLOCK`, `RUNIC_CHARACTER_TOKEN`, `RUNIC_CLIENT_CHAIN_ID` and `RUNIC_CLIENT_RPC_URL`, then rebuild the client, which reads the last three at build time. A client whose RPC is on the wrong chain shows no price.

## The anchor poster

`engine/kit-server/src/anchor.rs` posts each validated checkpoint to `Anchor`, on its own task, so the tick never waits for the chain. It runs when `RUNIC_ANCHOR` is set (`deploy/runic.env.example`); a bad configuration stops the server from booting, including an RPC on another chain or a signer that is not the Directory's `anchorPoster`. An RPC that does not answer at boot is left to the retries: any failure after boot is logged and retried with a growing delay, up to 5 minutes.

The `checkpoints` table is the retry queue and the chain is the cursor. Only the validator writes those rows, so only validated state is ever posted. Each post reads the row after the last epoch's `endTick`, which means a failed post, a dropped transaction, a reorg or a restart all resume from the same place. Rows written while the poster is down, or before it was first enabled, are posted in order when it comes back, one transaction each.

An epoch record:

| Field | Value |
|---|---|
| `world` | `keccak256(<gamemode id>)` |
| `epoch` | Counts from 1 on the contract; unrelated to the engine's content epochs |
| `startTick`, `endTick` | The ticks after the previous row, through this row |
| `prevRoot` | The previous epoch's `newRoot`; for epoch 1, the world's first checkpoint root |
| `newRoot` | The checkpoint row's state root |
| `journalCommitment` | `keccak256` over `tick (8 bytes, big endian) \|\| inputs_root` for every tick in the range, then `start tick \|\| keccak256(pack id) \|\| keccak256(snapshot)` for every content epoch whose first tick is in the range |
| `packHash` | `keccak256(<pack id>)` of the pack that ran `endTick`, `none` without a pack |

The commitment uses the journal's stored inputs roots, which hash the sealed payloads, so erasing an account's journal key does not change it.

A restart resumes to a new root at the same tick, because the pack's sandbox is rebuilt. A row may therefore differ from the `newRoot` already posted for its tick; the next epoch still chains from the posted root, and its commitment names the snapshot it resumed from, so an edited snapshot cannot pass as an ordinary restart.

Whenever the poster reads its place from the chain, it recomputes the last epoch's commitment from the local journal, and compares the local checkpoint root at that tick unless a restart began there. A mismatch or a missing tick (a database restored from before the last post, or a new world reusing the name) stops it posting and logs the error on every retry. Recovering means a new world id or restoring the right database; that is an operator's decision.

The signer is `keystore:<path>` with `RUNIC_ANCHOR_PASSWORD_FILE`, or `aws-kms:<key id>` on a build with `--features aws-kms`, with the AWS credentials from the usual environment. Rotating the key is one Directory write through the timelock; restart the server with the new key once it executes, as it refuses to boot with a key the Directory does not name. Make sure the poster address holds ETH: an empty wallet shows up only as retries in the log. `deploy/README.md` keeps the key and these settings away from the studio, which runs as the same user; on mainnet use a KMS key.

## Token metadata

`RendererV1` points marketplaces at `{baseURI}{id}`, and `kit-server` answers `GET /api/character/<id>` on the game port: the character's name, its picture (`RUNIC_CHARACTER_IMAGE`) and 3D model (`RUNIC_CHARACTER_MODEL`, as `animation_url`), and a `Status` attribute of `Active` or `Banned`, with `Banned until` for a timed ban. It says nothing about the owner. A token the listener has not seen is a 404.

The art is per form. `{item}` in either setting becomes the item in the character's first equipment slot, which is what it looks like, or `default` if nobody has played it. A game's `deploy.build` script bakes `<item>.png` and `.glb` into the game.json `deploy.art` folder from its catalogue at deploy. A saved item follows a form's place in the catalogue until that player next logs in, so reordering the catalogue can show the wrong form for an offline character.

Responses are cached for 60 seconds, and marketplaces keep their own copy for longer. After a ban, send `refreshMetadata(<id>)` from any funded wallet (`cast send <characterToken> "refreshMetadata(uint256)" <id>`) to emit ERC-4906's `MetadataUpdate`; the server does not send it yet. Until a marketplace refetches, a new ban shows late on its listing, and a buyer's protection is only as fresh as that copy.

## Checking the log

`kit-server verify-anchor`, with the flags the server runs with and `RUNIC_ANCHOR`, `RUNIC_CHAIN_ID`, `RUNIC_RPC_URL` and `RUNIC_ANCHOR_FROM_BLOCK` set, changes nothing and exits non-zero on the first failure:

```sh
kit-server verify-anchor --gamemode life --db <game.sqlite> --pack <pack.js> --cache <cache dir>
```

It reads every `Anchored` event for the world, refusing a log that ends short of the contract's latest record. Each epoch must continue the last, its `journalCommitment` must match the journal, and its `packHash` must name the pack that ran its last tick, with that pack's stored bytes matching its id. Then it replays the journal epoch by epoch from the `packs` table (`audit::replay`) and requires every posted root to be one the replay itself reached. The rows the poster read are never trusted for this.

A tick where a content epoch begins has two valid roots, the tick's own and the resume's, because the pack's sandbox is rebuilt and either can be the checkpoint row.

What it does and does not show:

- **Who can run it:** whoever holds the database. It needs the world secret, the seed's input until the drand swap, and the epochs' snapshots, so outsiders cannot replay yet. Anchors still bind the server to what it posted.
- **Snapshots are inputs.** Each restart resumes from a stored snapshot. Its hash is in the commitment, and the replay checks that the previous epoch ended in that state, in every area but the sandbox. An edit before the post therefore fails that check, and one after it fails the commitment. The first snapshot has nothing before it and is taken as given.
- **Erasure:** erasing an account's journal key makes its sealed records unreadable, so a replay across them fails with `erased`. Commitments still match, because they hash the sealed bytes.
- **Environment:** the collision or cache must be what the world ran on, and the engine build must match (`docs/DETERMINISM.md`).

## The purchase

Characters go on chain when `RUNIC_CHARACTER_TOKEN` is set (`deploy/runic.env.example`), for the server and for the client build. Guests are untouched: this only changes Privy sign-ins.

1. A signed-in player holding no character gets login error 32, and nothing about their account changes. A guest who backs out of the price keeps playing as that guest.
2. The game's login screen shows the price from the contract. A purchase pays only from a wallet linked to the player's Privy account, one the player brought first, else the embedded one, making an embedded one if they have none: the server only trusts wallets in the identity token, so a character bought by any other wallet would never reach them. On Buy, `network/characterPurchase.ts` opens Privy's funding for any shortfall in USDC, waits for it to arrive, approves and mints.
3. The client logs in again. Finding no character, the server reads the logs up to the chain's head (so a new mint never waits for the listener), then binds it: to the player's account with no character, else the guest in this browser, else a new account, which then asks for a name.

The server (`engine/kit-server/src/character.rs`) never sends a transaction. It follows `Transfer` logs into the `characters` table 5 blocks behind the head (about 10 seconds on Base), and applies a sale only if `ownerOf` still names the buyer, so a reorged-out sale kicks nobody. A login that finds no character also reads the unconfirmed blocks for the player's wallets, so a new mint plays at once. A login reads `ownerOf` when that table's answer is over 5 minutes old, never per tick. If the chain cannot be read, a known character plays on its last known owner, and an unknown one gets "try again" rather than an offer to buy a second.

`accounts.character_token_id` and `character_account` tie a save to its token. A sale clears the account's `privy_did` and `chain_address` and deletes its reconnect tokens, and a journaled operator kick ends the session within seconds. The account stays with the token, so the buyer's next login gets the character and its save. Any of a player's linked wallets counts as theirs.

A player holding several characters chooses at each login (login error 33 lists them, the one they last played first, and the next login names the token). Each keeps its own account and save, so a character bought on a marketplace is playable at once, and a token someone sends only adds a choice. A sale also ends any login still waiting at the gate, and takes the account's staff rank with it: neither `permission_level` nor the staff lists apply to the buyer. A move between a player's own linked wallets is not a sale.

Known limits:

- A player with one character is not asked, so a used one sent to a wallet holding no other plays as theirs. An account of theirs still waiting for a character is parked, and their next mint returns to it, but the purchase is only offered to a player holding none.
- A ban stays with the character when it is sold, on purpose: clearing it would let a banned player sell their way out. Its buyer is kicked on entry. The token's metadata shows it, as of the marketplace's last refresh.
- A seller is returned to the login screen with no message saying why.
- Gas sponsorship pays for what the client asks. Limit it to the USDC and character contracts with a Privy policy before mainnet.

## The mint

The client sends `USDC.approve(characterToken, price)`, then `characterToken.mint(maxPrice)` at the price shown to the player, as two sponsored transactions from the Privy embedded wallet with no wallet screens. Privy's `sendTransaction` takes one call, so they are not batched; an allowance left by a failed mint is reused on the retry. `mint(maxPrice)` refuses if the price is above `maxPrice`, and the client stops first, so a price change never charges more than the player saw. USDC goes straight to the treasury; the contract never holds any.

Measured on a Base Sepolia fork: the `mint` call uses about 271,000 gas (ERC-721 mint, USDC transfer, account creation and initialization), so about 295,000 for the whole transaction. The fork test fails above 320,000.

The registry and Tokenbound's proxy are open to anyone, so anyone can create and initialize a character's account before its mint. `mint` accepts such an account (it can only point at an implementation Tokenbound's Guardian trusts) and stops only on any other initialization failure.

One case the transfer rule cannot see: an account address that has not been deployed yet, for any character and any salt. Sending a character there leaves it inside that account once it is created, and if it is that character's own account, nobody can ever move it again. The rule reads the registry's bytecode footer rather than calling the account, so an account created but not initialized is still refused.

A character's account address is `registry.account(AccountProxy, 0, chainId, characterToken, tokenId)`; `accountOf(tokenId)` returns it before the mint. The server records it beside `character_token_id`.

## Amending a charter

An amendment is a new implementation and `upgradeToAndCall` through the timelock. New state goes in a new ERC-7201 namespace or is appended to `CharacterTokenStorage`; never reorder fields. Before proposing, diff `forge inspect CharacterToken storage-layout` against the deployed version. `test/CharacterTokenUpgrade.t.sol` rehearses one: token ids, owners and account addresses survive. To end amendment for good, upgrade to an implementation whose `_authorizeUpgrade` always reverts.

## Day-0 defaults

These follow the contract plan's recommendations and are cheap to revisit before the first deploy:

- **Payment** is approve and `mint`, no permit; `mintWithPermit` would make it one transaction, for one fewer Privy signature per purchase.
- **Price and renderer changes** go through the 48-hour notice; there is no faster steward key yet.
- **No appearance signer yet.** Stage 2 adds it to `CharacterTokenStorage` as an amendment.
- **No pause.** A prohibitive price or an amendment covers an emergency.
- **The anchor poster** is read from the Directory on every post, so rotating its key is one council write.
- **Royalty** is 5% to the Safe.
- **No `contractURI`** for collection metadata yet.
- **Name and symbol** are set at deploy (`CHARACTER_NAME`, `CHARACTER_SYMBOL`).
