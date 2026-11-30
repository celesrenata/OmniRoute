#!/usr/bin/env bash
# Create (or report) the opt-in Inkling combos through the management API. Needs a management key in OMNIROUTE_KEY_FILE.
#   OMNIROUTE_URL=http://127.0.0.1:20128 OMNIROUTE_KEY_FILE=/run/secrets/omniroute-mgmt scripts/inkling/seed-experimental-combos.sh [--dry-run]
# Existing combos of the same name are left alone (nothing is overwritten or deleted).
set -euo pipefail
URL=${OMNIROUTE_URL:?set OMNIROUTE_URL}; KEY=$(<"${OMNIROUTE_KEY_FILE:?set OMNIROUTE_KEY_FILE}")
HERE=$(cd "$(dirname "$0")" && pwd)
existing=$(curl -sf -H "Authorization: Bearer $KEY" "$URL/api/combos")
n=$(jq length "$HERE/experimental-combos.json")
for i in $(seq 0 $((n - 1))); do
  name=$(jq -r ".[$i].name" "$HERE/experimental-combos.json")
  if jq -e --arg n "$name" '(.combos // .)[] | select(.name == $n)' <<<"$existing" >/dev/null; then echo "exists: $name"; continue; fi
  if [ "${1:-}" = --dry-run ]; then echo "would create: $name"; continue; fi
  jq ".[$i]" "$HERE/experimental-combos.json" | curl -sf -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d @- "$URL/api/combos" >/dev/null
  echo "created: $name"
done
