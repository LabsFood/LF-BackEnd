#!/bin/sh
# Copy every stored file (Supabase Storage and the photos on R2), encrypt it like the
# database dump, upload it beside it. About once a week: each copy reads all the files,
# which counts in Supabase's monthly traffic. Called by backup.sh, after the database.
set -eu
set -o pipefail

if [ -z "${SUPABASE_URL:-}" ]; then
  echo "files: SUPABASE_URL is not set, files not copied"
  exit 0
fi
: "${SUPABASE_SECRET_KEY:?secret key of the same project}"
: "${PHOTOS_BUCKET:?R2 bucket of the photos}"
: "${PHOTOS_ACCESS_KEY_ID:?R2 key that reads it}"
: "${PHOTOS_SECRET_ACCESS_KEY:?R2 key that reads it}"

export AWS_DEFAULT_REGION=auto
folder="s3://${R2_BUCKET}/${BACKUP_PREFIX:-lf-api}-files/"
# 6 days: a copy missed or failed is made again the next night, not the next week.
oldest="$(date -u -d "@$(($(date +%s) - 6 * 86400))" +%Y-%m-%dT%H%M%SZ)"
# An empty folder makes "aws s3 ls" fail without a word; a real error says why.
latest="$(aws s3 ls "$folder" --endpoint-url "$BACKUP_ENDPOINT" | awk '{print $4}' | sort | tail -n 1 || true)"
if [ -n "$latest" ] && [ "$(printf '%s\n%s\n' "$oldest" "$latest" | sort | head -n 1)" = "$oldest" ]; then
  echo "files: last copy ${latest}, less than 6 days old"
  exit 0
fi

photos="$(mktemp -d)"
file="$(mktemp)"
trap 'rm -rf "$photos" "$file"' EXIT

echo "files: copying"
AWS_ACCESS_KEY_ID="$PHOTOS_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$PHOTOS_SECRET_ACCESS_KEY" \
  aws s3 cp "s3://${PHOTOS_BUCKET}/" "$photos" --recursive --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors
python3 /usr/local/bin/files.py "$photos" | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" > "$file"

stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
echo "files: uploading $(wc -c < "$file" | tr -d ' ') bytes"
aws s3 cp "$file" "${folder}${stamp}.tar.gz.age" --endpoint-url "$BACKUP_ENDPOINT" --only-show-errors
echo "files: done ${stamp}.tar.gz.age"
