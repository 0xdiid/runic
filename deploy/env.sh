# Sourced by the deploy scripts: /etc/runic/runic.env, exported, and the data dir the units and the build share.
set -a
. /etc/runic/runic.env
RUNIC_DATA_DIR=${RUNIC_DATA_DIR:-/var/lib/runic}
set +a
