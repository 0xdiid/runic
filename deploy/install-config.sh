#!/usr/bin/env bash
# Installs the systemd units, the Caddyfile and the Litestream config, rendered for the game and domains in
# /etc/runic/runic.env (deploy/render.mjs). Runs as root; setup.sh and deploy.sh call it.
set -euo pipefail
d=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
(
    . "$d/env.sh"
    node "$d/render.mjs" "$out"
)
install -m 644 "$out/systemd/kit-server.service" "$out/systemd/kit-server-failed.service" "$out/systemd/runic-studio.service" \
    /etc/systemd/system/
install -m 644 "$out/Caddyfile" /etc/caddy/Caddyfile
install -m 644 "$out/litestream.yml" /etc/litestream.yml
