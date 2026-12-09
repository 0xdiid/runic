# Sign-in

A player signs in with a name and password, or with a browser wallet. A game chooses which it offers; guests ([GUEST-PLAY.md](GUEST-PLAY.md)) are separate and follow `RUNIC_GUESTS`.

## The game's setting

`game.json` lists the methods under `signIn`:

| `signIn` | Offered |
| --- | --- |
| absent | `["password"]` |
| `["password"]` | a name and password |
| `["wallet"]` | a browser wallet (a signed EIP-4361 message) |
| `["password", "wallet"]` | both |
| `[]` | neither, so guests only |

`build-pack` copies it into `pack.manifest.json`, which kit-server reads at boot; the client reads it from the same `game.json` at build (`signInMethods` in `apps/client/config/gameConfig.ts`). `kit-server --sign-in password,wallet` overrides the manifest, and is how a server run without a pack (`--content`) offers anything but the default. An unknown method name stops the boot. A pack upgraded into a running world does not change the methods until the server restarts.

The server refuses a login by a method the game does not offer (code 3, "This game does not take that kind of sign-in."), whatever the client shows.

With characters on chain (`RUNIC_CHARACTER_TOKEN`, [CONTRACTS.md](CONTRACTS.md)) an account is the character a wallet holds, which a password cannot show. Such a server refuses password sign-in even if the game lists it, and a reconnect token of a password account stops resuming (code 32).

## Passwords

`Upstream::Login` carries `password: Option<String>` and `create: bool`. With a password and no session token:

- `create` set: make the account `username` with this password. The name goes through the same rules as any new account (characters, length, the word list, uniqueness across every kind of account). A taken name answers code 31; it never signs in to the existing account.
- `create` unset: sign in to `username`'s account. Nothing is ever made by a sign-in, so a mistyped name is "Wrong name or password.", not a new account.

What the server keeps and checks (`engine/kit-server/src/auth.rs`, `net.rs`):

- The password is hashed with argon2id (the `argon2` crate's default parameters) under a fresh 16-byte random salt, and the PHC string is stored in `accounts.password_hash`. The column is nullable and is added to an existing database when it is opened. Wallet accounts and guests have none, so no password signs in to them.
- A password is 8 to 128 bytes. The upper bound is checked before any hashing.
- A wrong password and a name with no password account get the same reply (code 3, "Wrong name or password."), and both run one argon2 verification: an unknown name is checked against a throwaway hash.
- Hashing runs on a blocking thread, outside the accounts lock, never on the tick thread. The stored hash is matched again under the lock before the account is signed in.
- Wrong passwords are counted per account (5) and per address (10, an IPv6 /64 as one address) over 15 minutes, in memory. A sign-in takes a try before its password is checked and gets it back only if the password was right, so simultaneous guesses cannot get past the limit. Past it the reply is code 9, "Too many wrong passwords. Please wait 15 minutes.", for a right password too. The count is by name whether or not the account exists. This lets anyone keep a name out of password sign-in for the window; reconnect tokens are not affected. Every login also goes through the per-address login limit (5 a minute).
- A new password account costs no identity, so it takes one of the address's new-guest slots (3 an hour, shared with new guests).
- The password is never logged, stored or echoed. The client keeps it only in the login form until the login is sent, and does not keep it for reconnects: a session whose reconnect token was spent returns to the login screen.
- The password crosses the network only inside the game's WebSocket. Production must serve that over TLS (`wss://`), which the Caddy configuration in `deploy/` does; a plain `ws://` server is for local development.

Reconnect tokens work for password accounts as for any other. A password account is not a guest (`player.guest` is false), and the staff lists (`DEVELOPER_USERNAMES` and the others) rank it as they do a wallet account.

There is no password change or recovery yet: an account holds no email or other contact. An operator can clear `accounts.password_hash` to lock an account.

## Wallets

Unchanged where a game offers them: the wallet signs an EIP-4361 message, the server checks the signature and the site it was signed for (`RUNIC_SIGN_IN_HOSTS`, else `PLAY_DOMAIN`, else any localhost), and the account is bound to the wallet address. Only externally owned accounts can sign in.

## The login screen

The canvas login a game without its own screen gets:

- **New User** opens the form to make an account, **Existing User** to sign in. With a password offered the form has a name and a password field (Tab or Enter moves between them, Enter in the password submits) and the button reads **Create** or **Log in**.
- Where the game also offers a wallet, **Use a wallet** under the form starts the wallet sign-in. A game offering only a wallet gets the form it had: **Sign in**, then a name for a new account.

A game's own login screen calls `OsrsClient.submitLogin`; for a password it sets `loginState.password` and `loginState.creating` first.

## Tests

- `engine/kit-server/src/auth.rs`: register, sign in, wrong password and unknown name refused alike, names shared across account kinds, the character gate, a database from before the column, the method list.
- `engine/kit-server/src/net.rs`: the per-account and per-address counts, and the new-account limit.
- `engine/kit-server/tests/smoke.rs`: the same over the WebSocket, and a server refusing the methods it does not offer; `tests/character.rs`: a password refused with characters on chain.
- `apps/client/tests/guest-login.test.ts`, `reconnect.test.ts`, `login-key-events.test.ts`: the login payload, a spent token, the form's fields.
