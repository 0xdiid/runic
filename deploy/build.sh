#!/usr/bin/env bash
# Builds everything production runs, in place. Runs on the VM as the runic user (deploy.sh calls it).
set -euo pipefail
cd "$(dirname "$0")/.."

. deploy/env.sh
: "${SITE_DOMAIN:?set SITE_DOMAIN in /etc/runic/runic.env}"
: "${RUNIC_GAME:?set RUNIC_GAME in /etc/runic/runic.env}"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

corepack yarn install --immutable
node --import tsx tools/ensure-cache.ts
corepack yarn workspace @runic/kit build-pack --game "$PWD/$RUNIC_GAME"
# The game's own build steps (game.json `deploy.build`), such as its token art (docs/CONTRACTS.md).
for script in $(node tools/game.mjs deploy-build); do node --import tsx "$script"; done
# The game's server binary, which the units run (deploy/render.mjs).
cargo build --release $(node tools/game.mjs server-cargo)

# The client connects to wss://PLAY_DOMAIN/, which Caddy hands to kit-server.
VITE_STUDIO_URL="https://$ADMIN_DOMAIN" \
    node tools/client-env.mjs "wss://$PLAY_DOMAIN" corepack yarn workspace @xrsps/client build
corepack yarn workspace @runic/studio build
