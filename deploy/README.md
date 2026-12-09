# Single-VM deploy

A game in production: one Ubuntu 24.04 VM runs kit-server, the studio service (admin dashboard) and Caddy, with
Litestream streaming the game database to object storage.

| Piece | Where | Notes |
|---|---|---|
| Landing page | `https://SITE_DOMAIN` | the game's `deploy.site` directory, static; `www.` redirects to it |
| Game client | `https://PLAY_DOMAIN` | static build, `/caches/*` from the data dir, WebSocket upgrades to kit-server |
| kit-server | `127.0.0.1:43594` | `kit-server.service`; SIGINT saves everyone on stop |
| Studio and admin | `https://ADMIN_DOMAIN` | static build plus the studio service on `127.0.0.1:3181`, wallet sign-in on |
| Room preview | `https://preview.SITE_DOMAIN` | Play in the editor: a second kit-server (`127.0.0.1:43714`) and the client dev server (`127.0.0.1:3714`), started by the studio on demand; guests only |
| Data | `/var/lib/runic` | `gamemodes/life/game.sqlite` (the whole game), `status.json`, built caches, and `gamemodes/life/ledger/` (a pack's ledger entries as append-only `.jsonl` files, for tailing and other tools; every entry is also a row of the database's `ledger` table, so the backup carries the whole ledger and a restored database can write the files again) |
| Backups | your bucket, `runic/life` | Litestream, continuous, 30 days of history |
| Config | `/etc/runic/runic.env`, `/etc/runic/admins.json` | game, domains, bucket keys; studio admins by wallet |

The VM builds from source, so give it at least 4 GB of RAM (Hetzner CX22 or larger).

`RUNIC_GAME` in `runic.env` picks the game. The systemd units, the Caddyfile and `litestream.yml` are templates:
`install-config.sh` fills each `{{name}}` from that game's `game.json` (pack, `defaultGamemode`, cache, `deploy.site`,
server binary) and the domains (`render.mjs`), then installs them. `build.sh` builds that server binary
(`kit-server`, or `kit-server-<name>` for a game whose `engine` crate builds one) and runs the game's `deploy.build` scripts. The table above shows the values for a game whose `defaultGamemode` is `life`. The scripts read `runic.env` through `env.sh`, which also sets the data dir (`RUNIC_DATA_DIR`, default `/var/lib/runic`) the build and the units share.

## First time

1. Create the VM and point DNS A records for the site (the bare domain), play, admin and `preview` at it, plus `www` (A record
   or CNAME to the bare domain).
2. As root on the VM: `bash setup.sh <git clone url>` (copy `deploy/setup.sh` over first, or `curl` it). For a private
   repo, add a deploy key for the `runic` user before running it.
3. Fill in `/etc/runic/runic.env` (see `runic.env.example`). Wallet sign-in messages are taken only for the configured
   sites: the game takes `PLAY_DOMAIN` (or `RUNIC_SIGN_IN_HOSTS`, comma separated `host[:port]`), the studio takes
   `ADMIN_DOMAIN` plus the hosts in `BUILDER_GAME_ORIGINS`.
4. List the wallets that may use the studio in `/etc/runic/admins.json`:
   `{"admins":[{"address":"0x…","label":"will","owner":true}]}`. `owner` unlocks admin actions.
5. A game in its own repository: as the `runic` user, clone it into `/srv/runic/games/<name>` (the engine ignores
   that folder) and commit an `engine.lock` file in it holding the engine commit to build with.
6. From your machine: `deploy/deploy.sh root@<vm>`.

## The anchor poster

The poster's settings and the RPC URL go in `/etc/runic/kit-server.env` (`kit-server.env.example`), which only `kit-server` reads. The studio runs as the same `runic` user and answers on the internet, so file permissions alone would not keep a key from it. Keep a testnet keystore where only root can read it, and hand it over as systemd credentials:

```ini
# /etc/systemd/system/kit-server.service.d/anchor.conf
[Service]
LoadCredential=anchor-keystore:/etc/runic/anchor/keystore
LoadCredential=anchor-password:/etc/runic/anchor/password
Environment=RUNIC_ANCHOR_SIGNER=keystore:%d/anchor-keystore
Environment=RUNIC_ANCHOR_PASSWORD_FILE=%d/anchor-password
```

On mainnet use a KMS key (`aws-kms:<key id>`, on a build with the `aws-kms` feature) so no key is on the VM at all.

## The RPC

The server's RPC (`RUNIC_RPC_URL`, read by the character listener and the poster) is a keyed provider on mainnet:
`RUNIC_CHAIN_ID=8453` and `RUNIC_RPC_URL=https://base-mainnet.g.alchemy.com/v2/<key>`. The key stays in
`kit-server.env`, and kit-server writes `<rpc url>` in its logs in place of the URL. Alchemy's free tier reads at most
10 blocks per `eth_getLogs` on Base, so set `RUNIC_LOG_CHUNK=10` there (default 200, the most `sepolia.base.org` allows;
paid tiers take any range). The listener reads chunk after chunk without pausing while it is behind, then polls every
5 s: at chunk 10 that is about 2 requests per poll (the head and one log read), about 0.4 a second, and catching up a
day (43,200 blocks) is about 4,300 log reads.

The client's `RUNIC_CLIENT_RPC_URL` stays a keyless public endpoint (`https://mainnet.base.org`): it ships in the
browser bundle, so any key in it would be public.

## Deploying

```bash
deploy/deploy.sh root@<vm>            # main
deploy/deploy.sh root@<vm> my-branch
```

It checks out the ref on the VM, runs `deploy/build.sh` (yarn install, cache, content pack, release kit-server, client
and studio builds), installs the rendered config (`install-config.sh`), restarts kit-server and the studio service, waits up
to 180 s for kit-server's `status.json` to show a boot after the restart (the deploy fails otherwise), and checks the
sites answer. When anyone is in the world it first tells them the world restarts in 60 s (`RESTART_WARNING=<seconds>
deploy/deploy.sh` changes it) and waits that long; an empty world restarts at once. A restart disconnects players for a
few seconds; the client brings them back.

## Alerts

kit-server posts to the Discord webhook in `RUNIC_NOTIFY_WEBHOOK` (set in `kit-server.service` for now; a value in
`kit-server.env` wins). Without one it posts nothing. Each kind is capped per hour, and the last one before the cap says
so.

| Alert | When | Cap per hour |
|---|---|---|
| Player reports | content `notify` lines | 30 |
| World up, stopped cleanly | each boot (and whether the last run ended cleanly), each clean stop | 10 |
| kit-server failed | systemd gave up restarting it (5 starts in 10 minutes): `kit-server-failed.service` | 3 |
| Character bought | the listener applies a mint under 300 blocks old | 30 |
| New player | an account or guest is created | 20 |
| Daily digest | the first status write of each UTC day: players, peak online, characters bought | 2 |
| Chain listener down | failing for 5 minutes, then once when it reads again | 4 |
| World full | the first login refused for room, then once after 10 minutes with room | 4 |
| Running late | the tick loop over two ticks behind for 30 s, then once after 60 s on time | 4 |
| Word filter | one player's chat, or one address's new names, hitting it 5 times in 10 minutes | 6 |
| Deploys | `deploy.sh`: started, finished or FAILED, with the commit | none |

Discord mentions are off in every post, so a name like `@everyone` pings nobody. `deploy/notify.sh <line>` posts one by
hand.

For a game in its own repository the ref is the game's branch, tag or commit, and the engine is checked out at the
commit its `engine.lock` names. It refuses to deploy over local changes in either checkout (rooms edited through the
studio): commit or discard them first.

## Restoring the database

As root on the VM:

```bash
systemctl stop kit-server litestream
set -a; . /etc/runic/runic.env; set +a
db=/var/lib/runic/gamemodes/life/game.sqlite
litestream restore -config /etc/litestream.yml -o /tmp/game.sqlite "$db"
rm -f "$db-wal" "$db-shm"
install -o runic -g runic -m 640 /tmp/game.sqlite "$db"
systemctl start kit-server litestream
```

## Behind Cloudflare

kit-server limits logins per player address, which it reads from `X-Real-IP` set by Caddy. Behind Cloudflare that
address would be Cloudflare's, so tell Caddy to trust Cloudflare's ranges, in the global options at the top of the
Caddyfile:

```
{
	servers {
		trusted_proxies static <Cloudflare's IPv4 and IPv6 ranges, from cloudflare.com/ips>
		client_ip_headers CF-Connecting-IP
	}
}
```

Then allow 80 and 443 only from those ranges in the firewall, so nobody reaches the VM around Cloudflare.

## Not covered yet

- Contract wallets (ERC-1271, such as a Safe or a Coinbase Smart Wallet) cannot sign in; the server checks signatures
  offline, so only externally owned accounts work.
- Builds run on the VM; a CI-built release would make deploys faster.
- One world, the game's `defaultGamemode`. Another gamemode needs its own unit, database path and Litestream entry.
