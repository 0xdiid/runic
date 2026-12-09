#!/usr/bin/env bash
# First-time setup of a fresh Ubuntu 24.04 VM, as root: bash setup.sh <git clone url>
# Then fill in /etc/runic/runic.env and /etc/runic/admins.json and run deploy/deploy.sh from your machine.
set -euo pipefail
repo=${1:?usage: setup.sh <git clone url>}
LITESTREAM_VERSION=0.3.13

apt-get update
apt-get install -y git curl ca-certificates gnupg build-essential pkg-config sqlite3 debian-keyring debian-archive-keyring apt-transport-https

# Caddy (its own apt repository)
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
# Node 24 (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y caddy nodejs
corepack enable

# Litestream
curl -fsSL -o /tmp/litestream.deb "https://github.com/benbjohnson/litestream/releases/download/v$LITESTREAM_VERSION/litestream-v$LITESTREAM_VERSION-linux-amd64.deb"
dpkg -i /tmp/litestream.deb

# The runic user owns the checkout and the data; Rust is installed for it.
id runic >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash runic
install -d -o runic -g runic /srv/runic
usermod -aG runic caddy
install -d -o root -g runic -m 750 /etc/runic
sudo -u runic -H bash -c 'curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal'
[ -d /srv/runic/.git ] || sudo -u runic -H git clone "$repo" /srv/runic

d=/srv/runic/deploy
[ -f /etc/runic/runic.env ] || install -o root -g runic -m 640 $d/runic.env.example /etc/runic/runic.env
# The data dir holds the database: the runic group only, which Caddy joins to serve the caches.
(. $d/env.sh && install -d -o runic -g runic -m 750 "$RUNIC_DATA_DIR")
[ -f /etc/runic/kit-server.env ] || install -o root -g root -m 600 $d/kit-server.env.example /etc/runic/kit-server.env
[ -f /etc/runic/admins.json ] || echo '{"admins":[]}' | install -o root -g runic -m 640 /dev/stdin /etc/runic/admins.json
install -D -m 644 $d/systemd/caddy-env.conf /etc/systemd/system/caddy.service.d/runic.conf
install -D -m 644 $d/systemd/litestream-env.conf /etc/systemd/system/litestream.service.d/runic.conf
bash $d/install-config.sh
# Litestream reads the database as root; the service user only needs the env file.
systemctl daemon-reload
systemctl enable kit-server runic-studio caddy litestream
# Caddy started at install, before it joined the runic group.
systemctl restart caddy

# Only SSH and HTTPS reach the box; kit-server and the studio service listen on 127.0.0.1.
if command -v ufw >/dev/null; then ufw allow OpenSSH && ufw allow 80,443/tcp && ufw --force enable; fi
echo "next: edit /etc/runic/runic.env and /etc/runic/admins.json, then run deploy/deploy.sh from your machine"
