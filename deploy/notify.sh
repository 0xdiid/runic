#!/usr/bin/env bash
# Posts one line to kit-server's Discord webhook (RUNIC_NOTIFY_WEBHOOK), read from the kit-server unit and
# /etc/runic/kit-server.env as systemd gives it to the server (the env file wins). No webhook: does nothing.
# Never fails its caller. Runs as root on the VM: deploy.sh and kit-server-failed.service call it.
#   deploy/notify.sh <line>
url=$({
    systemctl show kit-server -p Environment --value 2>/dev/null | tr ' ' '\n'
    cat /etc/runic/kit-server.env 2>/dev/null
} | sed -n 's/^RUNIC_NOTIFY_WEBHOOK=//p' | tail -n 1)
[ -n "$url" ] || exit 0
# Same body as kit-server's alert.rs: mentions off, under Discord's 2000 character cap.
body=$(node -e 'console.log(JSON.stringify({ content: process.argv[1].slice(0, 1900), allowed_mentions: { parse: [] } }))' "$1") || exit 0
curl -fsS -m 10 -o /dev/null -H 'Content-Type: application/json' --data-binary "$body" "$url" || echo "notify webhook failed" >&2
exit 0
