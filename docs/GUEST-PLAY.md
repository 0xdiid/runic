# Guest play

Visitors play without signing in. This page is about a game that signs players in with a browser wallet ([SIGN-IN.md](SIGN-IN.md) covers the methods a game can offer); a guest needs no wallet, and the on-chain plan puts the price at the first sign-in ([onchain-stages-research.md](reviews/onchain-stages-research.md), stage 1, "Where the price sits"). This is the guest half of that: anonymous play, and a guest's character moving to their wallet account when they first sign in. The purchase itself (the mint) comes later and sits at that same sign-in.

## The guest key

A guest is an ordinary account row with no `privy_did` and no `password_hash`. That column keeps its old name and holds a signed-in account's wallet address, lowercase; a row made under Privy keeps a `did:privy:...` value until the holder of its character signs in with the wallet that holds it, which re-keys the row to that wallet. A guest is identified by a guest key: 32 random bytes the client generates, base64url, kept in `localStorage` (`runic.guestKey`). The server stores only its SHA-256 (`accounts.guest_key_hash`, unique) and rejects keys shorter than 32 or longer than 128 characters, or outside `[A-Za-z0-9_-]`. Saves are keyed by account id, so nothing about a guest's save differs from a signed-in player's.

The key is a bearer secret for that browser. Clearing site data loses the guest; that is the trade for not having an identity provider.

## Staying signed in

The browser keeps `runic.lastLogin` (guest or wallet, and the chosen character; no secret) and logs in again on load: a guest with the guest key, a wallet player if the signed message the browser keeps (`runic.walletSignIn` in `localStorage`, 7 days) has not lapsed. "Log out", in the Start menu and on the login screen, forgets both. The guest key stays, so a guest can come back.

The newest login wins. It closes the account's other connection (close reason `replaced`, which the client does not reconnect from) and revokes that connection's token, then waits for its player to leave the world before answering.

## Login

`Upstream::Login` gains `guestKey: Option<String>`. The server reads a login in this order:

1. `sessionToken` set: resume, as before. Guests get session tokens like everyone, so reconnects work unchanged.
2. `password` set: a password sign-in ([SIGN-IN.md](SIGN-IN.md)). It sends no guest key and claims no guest.
3. `identityToken` set (a wallet sign-in):
   - The wallet already has an account: sign in to it. A guest key, if sent, is ignored and that guest account is left as it was.
   - The wallet is new and the guest key names a guest account: **claim** it. The row gets the wallet address, its guest key hash is cleared, and the player signs in to it with the character and save they had. The typed name is not needed.
   - Otherwise: the existing new-account flow (code 31 until a free name is chosen).
4. `identityToken` empty and `guestKey` set (guest):
   - The key names a guest account: sign in to it.
   - Otherwise: a new guest, through the same naming step (code 31, name rules and uniqueness unchanged).
5. None of these: refused.

A claim also deletes every reconnect token issued to the guest, and the guest key stops working, so nothing copied off the guest's device reaches the account once it is a wallet account.

Guest logins go through the per-IP login rate limit and the world capacity check. Since a guest costs no identity, making a new guest has its own limit (shared with new password accounts): 3 per address per hour, with an IPv6 /64 counting as one address. A login that may make a guest takes a slot under the accounts lock before it authenticates and gives it back if no guest was made, so simultaneous logins cannot get past the limit. Past it, the server answers "Too many new guests from here" (code 9); existing guests still get in. The staff lists (`DEVELOPER_USERNAMES`, `ADMIN_USERNAMES`, `MODERATOR_USERNAMES`) only grant rank to wallet and password accounts, so a guest cannot take a listed name's rank.

Guests are on unless the server sets `RUNIC_GUESTS=0`, which answers guest logins with "Guest play is off on this server."

## Client

A game's own login screen offers **Play as guest** beside **Sign in with wallet**. A guest picks a name the first time and is straight in after that. The client sends the stored guest key with a wallet sign-in too, so signing in claims the guest's character. It keeps the key afterwards: a claimed key is dead on the server and only starts a new guest, and an unclaimed one (the player already had a wallet account) still reaches the guest. The canvas login a game without its own screen gets has no guest button.

## Guests in the world

The world entry tells the sim whether the account is a guest: the high bit of the record's rank byte (`GUEST_BIT` in `kit-sim/src/social.rs`), set by kit-server for an account with neither a `privy_did` nor a `password_hash`. Older records never set it. The sim keeps it as `Player::guest`, left out of the state root and the snapshot while false so older ones match, and content reads it as `player.guest`. A claim ends the guest's session, so the next entry carries the wallet account's `false`.

What a guest may do is the game's decision. A game can offer a guest a full account from in game: it logs out and starts a wallet sign-in as soon as the login screen opens (`signInNext` in `apps/client/network/lastLogin.ts`). The guest key outlives the logout, so that sign-in claims the character, through the purchase where characters are on.

## Not in this change

- **The purchase.** With `RUNIC_CHARACTER_TOKEN` set, the claim waits for the mint: signing in without a character changes nothing, and the guest keeps playing until they buy ([CONTRACTS.md](CONTRACTS.md)).
- **Abandoned guests.** A guest who never returns keeps their name and save. Pruning guests unseen for N days is a follow-up once there is traffic to size it.
- **Bans.** A ban is per account, so a banned guest can start a new one, bounded by the new-guest limit.
- **Merging.** A player with a wallet account who plays as a guest and then signs in keeps their wallet account; the guest account is not merged into it.

## Tests

- `engine/kit-server/src/auth.rs`: guest create, resume, key bounds, claim (including the guest's old reconnect token failing), a spent key, a bound wallet ignoring a guest key, and staff ranks for wallet accounts only.
- `engine/kit-server/src/net.rs`: an IPv6 /64 counts as one network.
- `engine/kit-server/tests/smoke.rs`: a guest plays and is claimed over the WebSocket; `RUNIC_GUESTS=0`; guests on a server that refuses a sign-in signed for another site; the new-guest limit per address; a burst of simultaneous new guests from one /64.
- `apps/client/tests/guest-key.test.ts`: the client's key is stored, reused and in the form the server accepts.
- `apps/client/tests/guest-login.test.ts`: what guest and wallet logins send, and that a reconnect names the account.
- `engine/kit-sim/src/social.rs`: a guest's entry record round-trips its flag; `engine/kit-server/src/auth.rs`: a guest authenticates as one, a claimed account does not.
- `apps/client/tests/last-login.test.ts`: an upgrade starts one sign-in at the next login screen.
