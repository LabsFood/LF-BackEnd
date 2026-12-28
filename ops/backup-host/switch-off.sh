#!/usr/bin/env bash
# Stop production on this server, once the DNS names are back on Railway.
set -euo pipefail
cd "$(dirname "$0")"
curl -fsS -m 10 -o /dev/null https://api-mainstream-production.up.railway.app/ready \
  || { echo "The API on Railway does not answer: production stays here." >&2; exit 1; }
read -rp "Are the DNS names back on Railway for 10 minutes or more? Type yes: " answer
[ "$answer" = yes ] || { echo "Nothing stopped."; exit 1; }
docker compose down
echo "Stopped. Power the server off in the Scaleway console to stop paying for it."
