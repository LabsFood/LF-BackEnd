# Backup host

A server at another provider (Scaleway, Paris), prepared and powered off, that can run
the API, the site and the console if Railway's data centre is down. Same images, same
Supabase database, R2, Clerk and Stripe as production: only the place that runs them
changes. It does not cover an outage of Supabase itself.

| File | Role |
|---|---|
| `setup.sh` | prepares a fresh server, once |
| `set-env.sh` | stores the settings of a service, pasted from Railway |
| `switch-on.sh`, `switch-off.sh` | put production online here, and stop it |
| `test.sh`, `docker-compose.test.yml` | weekly rehearsal, no real key and no internet |
| `docker-compose.yml`, `Caddyfile` | the production stack and its HTTPS |

Booting the server starts nothing by itself. Production goes online with `switch-on.sh` only.

Versions: the API runs `ghcr.io/labsfood/lf-backend:production`, a tag that
`deploy-production.yml` moves at each deployment, rollbacks included. The site and the
console run `latest`, built from `main` at each release. The weekly test leaves the
images on the server's disk, so a switch still works if GitHub is down too.

## Before the first switch

- The site, the console and the Stripe, Clerk and Brevo webhooks use
  `https://lf-api.labsfood.fr`, never the `railway.app` address.
- The job leases (LF-BackEnd #182) are in production. Without them, the scheduled jobs
  run twice as soon as Railway comes back while this server is still on.

## Setup, once

**1. Server.** Scaleway → Instances: Ubuntu 24.04, Paris, 2 vCPU and 8 GB, 40 GB of block
storage, a flexible IPv4, your SSH key. Security group: inbound 22, 80 and 443 only. Set a
billing alert.

**2. Files.** From a clone of this repository:

```bash
scp -r ops/backup-host root@<ip>:/opt/
ssh root@<ip> /opt/backup-host/setup.sh
```

Run the `scp` again whenever this folder changes. It never overwrites the settings.

**3. Settings.** On the server, in `/opt/backup-host`. For each service: Railway → service
→ Variables → Raw Editor → JSON, copy, then:

```bash
./set-env.sh api       # LF-API-Backend, production, API-Mainstream
./set-env.sh site      # LF-Frontend, production, batchcooking-web
./set-env.sh console   # LF-Frontend, production, admin-dashboard
```

Railway does not show the value of a sealed variable: the script lists the empty ones.
**A key changed on Railway must be changed here too**, the same day.

**4. Images.** A GitHub classic token with `read:packages` only:

```bash
docker login ghcr.io -u <github login>   # paste the token as the password
```

**5. Backups.** An R2 token with Object Read only on `lf-db-backups`, and the private key
that decrypts the backups (`ops/db-backup/README.md`):

```bash
umask 077
cp secrets/backup.env.example secrets/backup.env && nano secrets/backup.env
nano secrets/age.key
./test.sh              # must end with "RESULT: ok"
```

**6. Weekly test.** A key that can only run the test. On your computer:

```bash
ssh-keygen -t ed25519 -N '' -C backup-host-test -f backup-host-test
ssh root@<ip> 'cat >> ~/.ssh/authorized_keys' \
  <<< "restrict,command=\"/opt/backup-host/test.sh\" $(cat backup-host-test.pub)"
ssh-keyscan -t ed25519 <ip>
```

GitHub → LF-BackEnd → Settings → Secrets and variables → Actions:

| Kind | Name | Value |
|---|---|---|
| Secret | `BACKUP_HOST_SSH_KEY` | content of `backup-host-test` (then delete both files) |
| Secret | `SCW_SECRET_KEY` | a Scaleway API key limited to Instances in this project |
| Variable | `BACKUP_HOST_KNOWN_HOSTS` | the line printed by `ssh-keyscan` |
| Variable | `BACKUP_HOST_IP` | the server's IP |
| Variable | `BACKUP_HOST_SERVER_ID` | the server's id; the test is skipped while it is empty |

**7. Site and console images.** In `batchcooking-web` and `admin-dashboard`, same GitHub
page: the variables and the secret listed in the `backup-image` job of `docker.yml`,
with Railway's values. The next release builds the images.

**8. Power the server off** in the Scaleway console, then run "Backup host test" by hand
in GitHub Actions.

## Switch over

When: Railway down for 60 minutes with no time given for its return. If the API still
answers `/health` but not `/ready`, the database is the problem: do not switch. Tell
customers and batch cookers first.

1. Scaleway console: power the server on. If Scaleway has no capacity for this type,
   change the type and try again.
2. `ssh root@<ip>`, then `cd /opt/backup-host && ./switch-on.sh`. Wait for "Everything runs".
3. Cloudflare → labsfood.fr → DNS. **Note the current value of each record first**, then
   change these five to type `A`, the server's IP, proxy **off** (grey cloud):
   `lf-api`, `www`, `batchcooking`, `admin`, and `labsfood.fr` itself.
   The proxy must be off: the certificates and the visitor addresses depend on it.
4. Within 5 minutes, check `https://lf-api.labsfood.fr/ready`, the site, a sign-in, the
   console. If a certificate is late: `docker compose logs caddy`, then
   `docker compose restart caddy`.
5. In Stripe, resend the webhook events that failed during the outage.
6. Release nothing during the outage. After a reboot of the server, run `switch-on.sh` again.

## Go back

1. Railway is stable: `https://api-mainstream-production.up.railway.app/ready` answers.
2. Cloudflare: put the five records back as noted (`lf-api`: `CNAME`
   `p4yzmafy.up.railway.app`, proxy off; the others with the proxy on).
3. Wait 10 minutes, then `./switch-off.sh` on the server.
4. Power it off in the Scaleway console. Shutting down from the server itself may keep it billed.
5. Look at the payments and scheduled jobs of the period in the console and in Stripe.

## Weekly test

`.github/workflows/backup-host-test.yml`, Monday morning. Powers the server on, checks that
the latest backup is under 30 hours old, restores it in memory, starts the three images on
that copy, compares the names of the API settings with Railway's (names only, never the
values), and powers the server off. It never touches a server that is already on, and
leaves it on if production started there meanwhile. It does not check the values of the
settings, nor those of the site and the console: the timed switch each quarter does.
