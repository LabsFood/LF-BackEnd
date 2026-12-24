#!/usr/bin/env bash
# Weekly rehearsal: restore the latest encrypted backup into a throwaway database and
# start the production images on it (docker-compose.test.yml: no real key, no internet).
#
# GitHub reaches it with a key that can run this script only (authorized_keys,
# command="…/test.sh"), with one word: test, or status (is production running here?).
set -euo pipefail
cd "$(dirname "$0")"

case "${SSH_ORIGINAL_COMMAND:-${1:-test}}" in
  status)
    running="$(docker compose ps -q)"
    if [ -n "$running" ]; then echo live; else echo idle; fi
    exit 0
    ;;
  test) ;;
  *) echo "usage: test | status" >&2; exit 2 ;;
esac

stack() { docker compose -f docker-compose.test.yml "$@"; }
work="$(mktemp -d -p /dev/shm)" # the decrypted copy stays in memory, never on the disk
passed="" # set on the last line: an interrupted run never reads as a success
cleanup() {
  if [ -z "$passed" ]; then
    stack ps -a || true
    for service in api site console; do echo "--- $service"; stack logs --no-log-prefix --tail 30 "$service" || true; done
  fi
  stack down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
  if [ -n "$passed" ]; then echo "RESULT: ok"; else echo "RESULT: FAILED"; fi
}
trap cleanup EXIT

echo "1/4 Images"
stack pull -q
# The live stack's own images too: they must already be here if GitHub is down that day.
docker compose pull -q caddy redis

echo "2/4 Latest backup"
set -a
. secrets/backup.env
set +a
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ENV_AUTH=true \
  RCLONE_CONFIG_R2_REGION=auto RCLONE_S3_NO_CHECK_BUCKET=true RCLONE_RETRIES=2 RCLONE_CONFIG=/dev/null \
  RCLONE_CONFIG_R2_ENDPOINT="${R2_ENDPOINT:-https://${R2_ACCOUNT_ID}.${R2_JURISDICTION:+${R2_JURISDICTION}.}r2.cloudflarestorage.com}"
folder="r2:${R2_BUCKET}/${BACKUP_PREFIX:-lf-api}"
latest="$(rclone lsf --files-only --include '*.dump.age' "$folder" | sort | tail -n 1)"
[ -n "$latest" ] || { echo "No backup in the bucket."; exit 1; }
# <date>T<HHMMSS>Z.dump.age, written by ops/db-backup/backup.sh
stamp="$(sed -E 's/^(.{10})T(..)(..)(..)Z.*/\1 \2:\3:\4 UTC/' <<<"$latest")"
hours=$((($(date +%s) - $(date -d "$stamp" +%s)) / 3600))
echo "$latest, $hours h old"
[ "$hours" -le 30 ] || { echo "The nightly backup has stopped."; exit 1; }
rclone cat "$folder/$latest" | age --decrypt -i secrets/age.key -o "$work/db.dump"

echo "3/4 Restore"
stack up -d --wait db
sql() { stack exec -T db psql -v ON_ERROR_STOP=1 -U lf -d lf -qAt "$@"; }
# What Supabase provides around our own tables: its roles, and the extensions, which
# "-n public" leaves out of the restore.
sql -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA extensions;'
stack exec -T db pg_restore --schema-only -f - < "$work/db.dump" \
  | sed -nE '/^CREATE EXTENSION .*(pgcrypto|btree_gist)/p' | sql
stack exec -T db pg_restore --no-owner --no-privileges --exit-on-error -n public -U lf -d lf < "$work/db.dump"
rm -f "$work/db.dump"
counts="$(sql -F ' ' -c 'SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM chef_profiles), (SELECT count(*) FROM meals), (SELECT count(*) FROM bookings)')"
read -r users chefs meals bookings <<<"$counts"
echo "users $users, batch cookers $chefs, dishes $meals, bookings $bookings"
if [ "$users" = 0 ] || [ "$meals" = 0 ]; then echo "The restored database is empty."; exit 1; fi

echo "4/4 Start the three services"
stack up -d --wait --wait-timeout 300
stack exec -T api node -e "fetch('http://127.0.0.1:8000/menus/week').then(async r=>{if(!r.ok)throw r.status;await r.json();console.log('menus of the week read from the restored database')}).catch(e=>{console.error('GET /menus/week:',e);process.exit(1)})"
echo "API, site and console answer."

# Names only, never a value: the workflow compares them with Railway's.
if [ -s secrets/api.env ]; then cut -d= -f1 secrets/api.env | sort | sed 's/^/API_SETTING /'; fi

docker image prune -f >/dev/null
# A server that sleeps all week is patched now.
if command -v unattended-upgrade >/dev/null; then unattended-upgrade || echo "Security updates failed (not blocking)."; fi
passed=1
