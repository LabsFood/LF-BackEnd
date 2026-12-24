#!/usr/bin/env bash
# Put production online on this server. Changes nothing for visitors until the DNS
# names point here (README, "Switch over").
#
#   ./switch-on.sh                         versions now in production
#   API_TAG=sha-fe5d58c ./switch-on.sh     a given API version
set -euo pipefail
cd "$(dirname "$0")"

for service in api site console; do
  [ -s "secrets/$service.env" ] || { echo "secrets/$service.env is missing (./set-env.sh $service)." >&2; exit 1; }
done

if curl -fsS -m 10 -o /dev/null https://api-mainstream-production.up.railway.app/ready; then
  echo "WARNING: the API on Railway still answers. Is this really an outage?"
fi
echo "This starts the API with the real database, Stripe, Brevo and URSSAF."
read -rp "Type production to go on: " answer
[ "$answer" = production ] || { echo "Nothing started."; exit 1; }

docker compose pull || echo "Pull failed: going on with the images already on this server."
docker compose up -d --wait --wait-timeout 300 || {
  docker compose ps -a
  echo "Not everything started: docker compose logs <api|site|console>" >&2
  exit 1
}
docker compose images
echo "Everything runs. Now point the DNS names here (README, Switch over, step 3)."
