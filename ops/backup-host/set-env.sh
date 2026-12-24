#!/usr/bin/env bash
# Store the settings of one service, pasted from Railway: service → Variables →
# Raw Editor → JSON. Values go to secrets/<service>.env exactly as they are.
#
#   ./set-env.sh api|site|console     then paste, Enter, Ctrl-D
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-}" in api | site | console) ;; *) echo "usage: $0 api|site|console" >&2; exit 2 ;; esac

umask 077
if [ -t 0 ]; then
  echo "Paste the JSON of $1 (nothing is shown), then Enter and Ctrl-D:"
  trap 'stty echo' EXIT
  stty -echo
fi
json="$(cat)"
jq -e 'type == "object" and length > 0' >/dev/null 2>&1 <<<"$json" \
  || { echo "Not a JSON object: use the JSON tab of the Raw Editor. Nothing saved." >&2; exit 1; }

# REDIS_URL is replaced by the server's own Redis (docker-compose.yml).
settings="$(jq 'with_entries(select(.key | test("^RAILWAY_|^REDIS_URL$") | not) | .value |= tostring)' <<<"$json")"
names() { jq -r "[to_entries[] | select(.value | $1) | .key] | join(\", \")" <<<"$settings"; }

refs="$(names 'contains("${{")')"
[ -z "$refs" ] || { echo "These still hold a Railway reference (\${{…}}), put the real value: $refs. Nothing saved." >&2; exit 1; }
lines="$(names 'test("[\r\n]")')"
[ -z "$lines" ] || { echo "These hold a line break, which an env file cannot carry: $lines. Nothing saved." >&2; exit 1; }
empty="$(names '. == ""')"
[ -z "$empty" ] || echo "Empty (sealed on Railway?): $empty"

jq -r 'to_entries[] | "\(.key)=\(.value)"' <<<"$settings" > "secrets/$1.env.new"
mv "secrets/$1.env.new" "secrets/$1.env"
echo "secrets/$1.env: $(wc -l < "secrets/$1.env") settings saved."
