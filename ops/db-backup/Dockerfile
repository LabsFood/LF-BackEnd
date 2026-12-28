# Nightly backup of the production database, run as a Railway cron service.
# pg_dump 17 reads a Postgres 15 or 17 server (Supabase), so one client fits both.
FROM postgres:17.12-alpine3.24

RUN apk add --no-cache age aws-cli python3 \
  && adduser -D -u 10001 backup

COPY --chmod=0755 backup.sh files.sh files.py /usr/local/bin/

USER backup
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/backup.sh"]
