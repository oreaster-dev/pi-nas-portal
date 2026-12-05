#!/usr/bin/env bash
# Update Pi NAS Portal to the latest version and restart it.
# Safe to re-run: preserves your config, accounts, and data.
#   sudo bash update.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
if [[ -d .git ]]; then
  echo "Pulling latest…"
  git pull --ff-only || true
fi
exec bash install.sh --yes
