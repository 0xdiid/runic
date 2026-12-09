#!/usr/bin/env bash
# Deploys a branch, tag or commit to the VM: deploy/deploy.sh <ssh host> [ref, default main]
# For a game in its own repository (cloned into games/<name>), the ref is the game's and the engine is checked out at
# the commit the game's engine.lock names.
# Restarting kit-server saves and disconnects everyone; clients reconnect. When anyone is online they are warned
# RESTART_WARNING seconds (default 60) before the restart. Posts start, finish or failure to the notify webhook.
set -euo pipefail
host=${1:?usage: deploy.sh <ssh host> [ref]}
ref=${2:-main}
warning=${RESTART_WARNING:-60}

ssh "$host" sudo bash -s -- "$ref" "$warning" <<'REMOTE'
set -euo pipefail
ref=$1
warning=$2
as_runic() { sudo -u runic -H "$@"; }
notify() { [ -x /srv/runic/deploy/notify.sh ] && /srv/runic/deploy/notify.sh "$1" || true; }
commit=$ref
trap 'code=$?; [ "$code" = 0 ] || notify "deploy FAILED (exit $code): $commit"' EXIT
. /etc/runic/runic.env
game=/srv/runic/$RUNIC_GAME
# The build adds the game's crate to the engine's lockfile.
as_runic git -C /srv/runic checkout --quiet -- Cargo.lock
# Fails on local changes (rooms edited through the studio): commit or discard them first.
checkout() {
    as_runic git -C "$1" fetch --quiet --tags origin
    as_runic git -C "$1" checkout --quiet --detach "origin/$2" 2>/dev/null ||
        as_runic git -C "$1" checkout --quiet --detach "$2"
}
if [ -d "$game/.git" ]; then
    # A game in its own repository: the ref is the game's, and its engine.lock names the engine commit.
    checkout "$game" "$ref"
    checkout /srv/runic "$(as_runic cat "$game/engine.lock")"
    commit="$(as_runic git -C "$game" log -1 --format='%h %s') on engine $(as_runic git -C /srv/runic log -1 --format='%h')"
else
    checkout /srv/runic "$ref"
    commit=$(as_runic git -C /srv/runic log -1 --format='%h %s')
fi
notify "deploy started: $commit"
echo "building $commit"
as_runic bash -lc /srv/runic/deploy/build.sh
# Config ships with the code.
bash /srv/runic/deploy/install-config.sh
systemctl daemon-reload
. /srv/runic/deploy/env.sh
gamemode=$(node -p "require('/srv/runic/$RUNIC_GAME/game.json').defaultGamemode")
# kit-server rewrites status.json (tick.rs write_status) only while its tick loop runs, and stamps it with its boot
# time: a fresh one from a boot after the restart means the pack loaded and the world is ticking.
status="$RUNIC_DATA_DIR/gamemodes/$gamemode/status.json"
# Warns the players in the world, if any, and gives them time to finish what they are doing. The running world
# takes the operator record on its next tick.
if node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    process.exit(Date.now() - s.updatedMs < s.staleMs && s.online.length > 0 ? 0 : 1)' "$status" 2>/dev/null; then
    bin=$(systemctl show kit-server -p ExecStart --value | sed -n 's/.*path=\([^ ;]*\).*/\1/p')
    if as_runic "$bin" operator --gamemode "$gamemode" --db "$RUNIC_DATA_DIR/gamemodes/$gamemode/game.sqlite" --as deploy \
        announce "The world is restarting for an update in $warning seconds. You will be brought back."; then
        echo "players are online: restarting in $warning s"
        sleep "$warning"
    fi
fi
# Backups are optional: `systemctl disable --now litestream` leaves them off.
svcs="kit-server runic-studio"
systemctl is-enabled --quiet litestream && svcs="$svcs litestream"
restarted=$(node -p 'Date.now()')
# kit-server gives up after 5 starts in 10 minutes (kit-server.service); a deploy is a fresh start.
systemctl reset-failed kit-server 2>/dev/null || true
systemctl restart $svcs
systemctl reload caddy
up=
for _ in $(seq 180); do
    if node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        process.exit(s.bootMs >= Number(process.argv[2]) && Date.now() - s.updatedMs < s.staleMs ? 0 : 1)' "$status" "$restarted" 2>/dev/null; then
        up=1
        break
    fi
    sleep 1
done
[ -n "$up" ] || { echo "kit-server did not come up within 180 s"; systemctl --no-pager status kit-server; exit 1; }
systemctl is-active --quiet $svcs caddy || { systemctl --no-pager status $svcs caddy; exit 1; }
curl -fsS -o /dev/null "https://$SITE_DOMAIN/"
curl -fsS -o /dev/null "https://$PLAY_DOMAIN/"
curl -fsS -o /dev/null "https://$ADMIN_DOMAIN/auth/config"
echo "deployed: https://$SITE_DOMAIN, https://$PLAY_DOMAIN and https://$ADMIN_DOMAIN"
notify "deploy finished: $commit"
REMOTE
