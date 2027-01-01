# AGENTS.md

## Cursor Cloud specific instructions

### Application specifications

The product specs `docs/SPEC-BACKEND.md` and `docs/SPEC-ADMIN-DASHBOARD.md` and the gap register `docs/evolution/platform-spec-alignment-evolution.md` are **not in this repo**: commit `559c4d6` (2026-10-13) removed them. Read the last committed copy with `git show 559c4d6^:docs/SPEC-BACKEND.md` (same for the others). They give product intent; what is built is in Swagger (`/docs`) and this file. Stack and backend architecture: [`stack.md`](stack.md), [`docs/architecture.md`](docs/architecture.md).

### Services overview

| Service              | Port | Purpose                                                   |
| -------------------- | ---- | --------------------------------------------------------- |
| NestJS API (primary) | 8000 | REST API — booking, auth, integrations                    |
| PostgreSQL 16        | 5432 | Primary data store via Supabase Postgres URL (**Prisma**) |
| Redis 7              | 6379 | Messaging rate limit and realtime fan-out _(optional)_    |

### Starting backing services

```bash
# Start Docker daemon (required first)
sudo dockerd &>/tmp/dockerd.log &

# Bring up Postgres (Redis optional: messaging falls back to in-process)
sudo docker compose up -d postgres
# sudo docker compose up -d postgres redis
```

### Running the NestJS API (primary)

Either bring up the whole stack with Compose, or run the API locally against
the dockerised Postgres (Redis optional).

```bash
# Option A — full stack in Docker (Compose v2)
# If `docker compose up --build` errors with unknown flag --build, use:
#   docker compose build api && docker compose up api
sudo docker compose build api && sudo docker compose up api

# Option B — local dev with hot-reload (recommended while iterating)
# Put secrets in repo-root `.env` (optional `.env.local` overrides). No `apps/.env` needed.
cd apps
npm install
export SUPABASE_DB_URL="postgresql://lf:lf@localhost:5432/lf_backend"
# export REDIS_URL="redis://localhost:6379/0"   # optional, see Messaging below
export CLERK_SECRET_KEY="sk_test_placeholder"   # any non-empty string works locally
export SUPABASE_DB_MIGRATION_URL="${SUPABASE_DB_MIGRATION_URL:-$SUPABASE_DB_URL}"
npm run db:migrate       # apply Prisma migrations once (see docs/database-connection.md)
npm run start:dev        # listens on 8000
```

**Local**

- Swagger UI: http://localhost:8000/docs
- OpenAPI: http://localhost:8000/openapi.json
- Health: http://localhost:8000/health
- Readiness: http://localhost:8000/ready (pings Postgres)

**Production (Railway public domain)** — copy from Railway → service → **Networking**; do not use `*.railway.internal` in a browser:

- Swagger UI and OpenAPI: **not served** (`API_DOCS_ENABLED`, off where `ENVIRONMENT=production`; the develop service sets `true`)
- Health: `https://lf-api.labsfood.fr/health`
- Readiness: `https://lf-api.labsfood.fr/ready`

### Database (Prisma)

```bash
cd apps
npm run db:migrate                    # apply pending migrations (deploy)
npm run db:resolve -- --applied <name>  # baseline: mark migration applied without DDL
npm run db:migrate:dev                # dev: create/apply migrations
npm run db:studio                     # Prisma Studio
```

Docker `api` runs `prisma migrate deploy` on container start (`apps/scripts/docker-entrypoint.sh`, `apps/Dockerfile`). Config: `apps/prisma.config.ts`. Schema: `apps/prisma/schema.prisma`.

### Railway production

Deploy checklist: [`docs/deploy/railway.md`](docs/deploy/railway.md). Build settings (Dockerfile `/apps/Dockerfile`, health check) live on the Railway service, not in a file. Set `SUPABASE_DB_URL` (transaction pooler :6543), `SUPABASE_DB_MIGRATION_URL` (session or direct :5432), `CLERK_SECRET_KEY`, `CORS_ORIGINS`, `NODE_ENV=production`. Health check path: `/health`. Public API base URL: Railway **Networking** domain (see README **API endpoints**).

### Linting and testing

```bash
cd apps
npm run lint        # eslint + prettier
npm run build       # tsc via @nestjs/cli, output to dist/
npm test            # jest unit tests
```

The `*.integration.spec.ts` suites run in CI on a throwaway Postgres (`ci.yml`, « Tests on a real
database »); locally each is skipped until its `…_IT_DB` variable names a migrated database.
A job that reads rows « due » goes through `eachDue` (`common/jobs/each-due.ts`), never a plain
`take`: rows that wait would hide the ones behind.
A job is declared with `MonitoredCron`, and calls `jobFailed(error)` wherever it catches an
error to go on: without it Sentry marks the run as a success. A status and the bell that
tells of it are written together (`moveAndTell`); a number that must not repeat is taken
under a lock (`common/numbering.ts`).

### Auth testing without Clerk

With `CLERK_SECRET_KEY=sk_test_placeholder`, `ClerkAuthGuard` decodes the JWT
payload without JWKS verification so any well-formed JWT with a `sub` claim works
locally. When a real `sk_test_…` / `sk_live_…` key is set, tokens are verified
via `@clerk/backend` (`verifyToken`). Generate a local stub token with Node:

```bash
node -e '
  const h = Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
  const p = Buffer.from(JSON.stringify({sub:"user_test_123",email:"test@example.com"})).toString("base64url");
  console.log(`${h}.${p}.signature`);
'
```

Use the token as `Authorization: Bearer <token>` against `/thisUser`, `/me`, or
`/me/bookings`.

### Clerk webhooks and DB sync

Architecture: [`docs/auth/clerk-supabase-sync.md`](docs/auth/clerk-supabase-sync.md). Frontend/backend boundary: [`docs/auth/clerk-integration-contract.md`](docs/auth/clerk-integration-contract.md).

- Public sign-up happens at Clerk only (robot check, verified address); the API creates the `users` row from the webhook or the first `GET /me`. `POST /auth/register` was removed on 2026-12-28: it skipped both checks.
- Onboarding form 2 (authenticated, clients): `PATCH /me/profile`. **The body never carries a role**; a submitted `role` is a `400`.
- Chef self-edit (authenticated, verified batch cookers only): `PATCH /me/chef-profile` updates `displayName`, `bio`, `city`, `serviceRadiusKm` and the shared identity fields. It **never creates a profile and never changes a role** — a client calling it gets a `404`, a candidate awaiting approval a `403 CHEF_NOT_VERIFIED`. `isActive`, `isVerified`, payout/calendar ids, SAP route and intervention zones are refused. Batch cooker accounts are created by submitting a candidature (see _Chef onboarding_ below).
- Webhook endpoint (public, Svix-verified): `POST /webhooks/clerk` — set `CLERK_WEBHOOK_SIGNING_SECRET` from Clerk Dashboard.
- One-off Postgres → Clerk (real key only): `npm run db:sync:clerk` or `npm run db:sync:clerk:dry` from `apps/`.
- One-off Clerk → Postgres backfill (real key only): `npm run db:backfill:clerk -- --email <addr> | --clerk-id <user_…> | --all`. **Writes require `--yes`**; without it the script dry-runs and prints the target database host. Use for Clerk accounts created before the webhook existed. Optional `--role <client|chef|admin>`; existing rows keep their role unless it is passed.

> ⚠️ **Env precedence:** `loadRepoEnv()` lets repo-root `.env.local` **override shell-exported variables**. Exporting `SUPABASE_DB_URL` or `CLERK_SECRET_KEY` on a command line does **not** redirect these scripts — they will use `.env` / `.env.local` and can reach hosted Postgres when you believe you are on localhost. Check the `Database :` line the script prints before writing.

- **Deleting an account archives it** (`DELETE /me`, `DELETE /admin/users/:id`, Clerk `user.deleted`; MajorD 08/12): sign-in is gone, the `users` row and everything attached (bookings, conversations, requests, reviews, URSSAF records) stay read-only until `users.retention_until` (5 years after deletion, or 10 after the last booking), then `AccountRetentionCron` (daily, 04:00 UTC) anonymises it (`account-erasure.service.ts`: files first, then every table that names or locates the person; a new column holding personal data is added there). The same job erases contact messages without an account after 3 years and the people on a gift card 5 years after its end. Allergies, preferences and home access notes are erased at once; the address moves to `archived_email`. No FK from `users` cascades any more. Admins see archives under `GET /admin/clients?activity=archived`; opening one is audited, editing it is `409 ACCOUNT_ARCHIVED`.
- **No route changes a role** (MajorD, 22/12): each role has its own onboarding, and a switched account would skip it. A client comes from sign-up or a pre-registration, a batch cooker from a candidature, an admin from SQL.
- Client pre-registration (admin, real key only): `POST /admin/users` takes `email`, `firstName`, `lastName` (a `role` or a `password` is a `400`), creates the client account without a password and emails a 7-day single-use sign-in link (`BREVO_TPL_CLIENT_SIGN_IN_LINK`), **never returned in the response**: `delivered: false` says it did not leave, `POST /admin/users/:id/sign-in-link` sends a new one. `409 EMAIL_ALREADY_USED`, `503` with `sk_test_placeholder`. A batch cooker is pre-registered with `POST /admin/chef-applications`.
- **Client page of the console**: `GET /admin/clients/:id/overview` gathers what is scattered elsewhere (payments with HT, VAT and invoice, conversations, contact messages, quotes, issues, reviews, URSSAF state) and `todo`, what waits for the team (`domain/client-overview.rules.ts`). Bookings stay at `GET /admin/bookings?clientId=`. Message bodies and the URSSAF dossier are not in it: reading them is audited, on their own routes. `GET /admin/payment-invoices/:id/download-url` opens an invoice the platform generated.
- Admins: promote via SQL/Prisma Studio (`UPDATE users SET role = 'admin' WHERE email = '…'`); no endpoint does it.

### Payments (Stripe)

Contract and rationale: [`docs/payments/stripe-payments-contract.md`](docs/payments/stripe-payments-contract.md).
Change register: [`docs/evolution/payments-stripe-cb-evolution.md`](docs/evolution/payments-stripe-cb-evolution.md).

- Modules: `modules/payments/` (`PaymentsModule`) + `modules/stripe-webhooks/` (`StripeWebhooksModule`).
- A card payment is a **Stripe Connect destination charge**: the platform keeps the commission as
  `application_fee_amount`, the chef's connected account gets the rest. A payment is settled
  **only** by the webhook, never on the client's word.
- Client: `POST /payments/checkout-session` → a Stripe Checkout `url`, or `POST /payments/intent`
  → `{ clientSecret, … }` for Stripe.js. Both require a payable booking owned by the caller (see
  _Paying a prestation_ below) **and** a verified chef with `chargesEnabled` + `payoutsEnabled`,
  otherwise `409`.
- Chef: `POST/GET /me/chef-profile/stripe-connect/{link,status}` (Express onboarding — links are
  single-use, never cache them), `POST/GET /me/chef-profile/sepa-mandate*` (the mandate the CESU and
  immediate-advance commissions are debited against), `GET/PATCH /me/chef-profile/sap` (NOVA vs cooperative declaration).
- Fiscal attestation totals: `GET /me/fiscal-attestations/:year`, `GET /admin/fiscal-attestations[/:clientId]`.
  JSON only — no PDF.
- Without `STRIPE_SECRET_KEY` every payment route answers `503`; the webhook also needs
  `STRIPE_WEBHOOK_SECRET`, plus `STRIPE_CONNECT_WEBHOOK_SECRET` on deployed environments
  (`account.updated` comes from a second, "Connected accounts" Dashboard endpoint).
  Commission: the admin setting, falling back to `PAYMENTS_COMMISSION_RATE_BPS=1500` (15 % HT)
  and `PAYMENTS_COMMISSION_VAT_RATE_BPS=2000`.
- VAT of a prestation: `platform_settings.service_vat_rates`, dated periods read through
  `payouts/service-vat.ts` (default 10 %). A new rate is a new period, never a deploy; a
  payment keeps the rate of its day.

Local webhook loop:

```bash
stripe listen --forward-to localhost:8000/webhooks/stripe   # prints the whsec_… secret
stripe trigger payment_intent.succeeded
```

Put the printed secret in repo-root `.env` as `STRIPE_WEBHOOK_SECRET` (mind the env-precedence
warning above — `.env.local` overrides shell exports). Signature verification runs against the
**raw** request bytes captured by the `preParsing` hook in `apps/src/main.ts`; any new
signature-verified webhook path must be added to `WEBHOOK_RAW_BODY_PATHS` in
`apps/src/auth/fastify-raw-body.ts`.

### Chef onboarding (FLOW-01)

Candidature (creates the account) → KYC documents → admin validation. Module:
`modules/chef-onboarding/`. Spec: [`FLOW-01-candidature-batch-cooker.md`](../batchcooking-web/docs/api/FLOW-01-candidature-batch-cooker.md) (in `batchcooking-web`),
PRD: `.claude/prds/batchcooker-chef-onboarding.prd.md` (not in the repo since `559c4d6`: `git show 559c4d6^:.claude/prds/batchcooker-chef-onboarding.prd.md`).

**Submitting a candidature creates the account**: a Clerk user with no password,
the `users` row (`role: chef`) and a chef profile with `isVerified` and
`isActive` false. The candidate is **browse-only** until approval — the
candidature and its documents are the only things they can act on, enforced in
the API (`PATCH /me/chef-profile` → `403 CHEF_NOT_VERIFIED`). **Not yet enforced
on the client-side routes** — `POST /me/bookings`, `POST /quotes` and
`POST /me/quotes/:id/offers/:offerId/accept` (and the deprecated
`POST /me/quotes/:id/accept`) accept any chef account, verified or not, refusing
only a booking or request addressed to the caller's own profile (`SAME_PERSON`);
the rest waits on the self-dealing guard (see the `ponytail:` note on
`assertNoConflictingProfile`). Approval sets
`isVerified` (and `isActive` if asked) and is refused with
`409 DOCUMENT_REQUIRED` unless every blocking document is `valid`. A refused
candidate keeps the account, sees the reason and the reapply date, and can
reapply from it.

| Actor                       | Routes                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Public                      | `POST /chef-applications`, `GET /referentials/regions`                                                                                                                                                             |
| Signed-in candidate or chef | `GET\|PATCH /me/chef-application`, `POST /me/chef-application/reapply`, `GET /me/chef-documents`, `POST /me/chef-documents/:type/upload-url`, `.../confirm`, `GET /me/chef-documents/:type/versions`, `.../preview-url` |
| Admin                       | `GET /admin/chef-applications[/:id]`, `GET .../documents/:type/download-url`, `PATCH .../documents/:type`, `POST .../request-changes`, `.../approve`, `.../reject`, `POST /admin/chef-users/:id/resend-invitation` |

- **Public account creation**: the sign-in link (Clerk sign-in token, 7 days,
  single use) is emailed to the submitted address and **never returned in the
  response** — with no password on the account, the inbox is the only way in, so
  submitting someone else's address yields an account nobody can open. An address
  that already has an account is refused with `409 EMAIL_ALREADY_USED` and nothing
  is attached to it. `ThrottlerGuard`, 5 per hour per IP. If anything fails after
  the Clerk user exists, the Clerk user is deleted.
- **That email is load-bearing.** `BREVO_API_KEY` and
  `BREVO_TPL_APPLICATION_RECEIVED` are **required** wherever candidatures are
  accepted, and `BREVO_TPL_SIGN_IN_LINK` for the admin resend: without them the
  account is created but nobody can get into it. A lost email is recorded as a
  failed `application.sign_in_link_email` audit row against the candidature.
- **Verification only through approval**: `PATCH /admin/chefs/:id/verification`
  refuses `isVerified: true` for a profile whose candidature is not approved, and
  `isActive: true` for an unverified profile. Profiles older than FLOW-01 (no
  candidature) keep the manual path.
- **One profile per account** (`assertNoConflictingProfile`): an existing client
  cannot apply from their account. The client ↔ chef switcher is deferred — see
  the `ponytail:` note there.
- **Documents** live in one append-only `chef_documents` table owned by the chef
  profile from the first upload, so the candidature and the living dossier are
  the same rows and history cannot drift. `missing` is derived, never stored.
- **Storage**: private Supabase bucket (`SUPABASE_KYC_BUCKET`), signed PUT to
  upload and 5-minute signed GET to read. Files never transit the API. Supabase
  fixes the upload token at 2 h; that is not configurable.
- **Daily job** (`ChefDossierCron`, 06:00): expiry warnings at J-60/30/7/3/1 (verified
  chefs), expiry + automatic suspension the day after the last
  valid day, replaced versions ignored, retention purge of the documents
  of unverified profiles refused 3 months ago or idle 6 months (the account and
  the candidature row stay). In-process; a lease (`withJobLease`) lets one
  replica run it at a time.
- **Suspension episode**: `chef_profiles.auto_suspended_at` marks an _open
  automatic-suspension episode_, not merely "offline". Depositing a replacement
  brings the storefront back immediately (§7 "réversible immédiatement") while
  leaving the column set, so `auto_suspended_at IS NOT NULL AND is_active`
  means _live on an unreviewed document_ — those dossiers sort first in the
  admin queue and carry `reactivatedPendingReview`. An admin validating the
  replacement clears the column; refusing it takes the chef back offline. A
  chef an admin deactivated has a null column and is never auto-reactivated.
- **Emails**: Brevo templates, ids in `BREVO_TPL_*`. An unset id is a logged
  no-op, so an email outage never rolls back an approval.

### Dishes, menus, publication and moderation (FLOW-02)

Batch cookers publish their own dishes and weekly menus; admins moderate after the
fact. Module: `modules/dishes/`. Spec:
[`FLOW-02-plats-et-menus.md`](../batchcooking-web/docs/api/FLOW-02-plats-et-menus.md) (in `batchcooking-web`), PRD:
`.claude/prds/chef-dishes-menus.prd.md` (not in the repo since `559c4d6`: `git show 559c4d6^:.claude/prds/chef-dishes-menus.prd.md`).

- **`meals` is the dish.** `chef_profile_id` is the owner (null: Lab's Food
  content), `created_by_user_id` the author, for attribution only. The legacy
  `/admin/meals` and `/admin/menu-weeks` routes touch Lab's Food rows only.
- **One access rule** (`ChefContentService`): another chef's dish or menu is 404
  on a read and `403 CONTENT_NOT_OWNED` on a write. Writes need an approved chef
  (`CHEF_NOT_VERIFIED`); publishing also needs a `validated` dossier.
- **The recipe is private**: `ingredients`, `steps`, `reheating`, `storage` never
  reach a public route or a client before the prestation (`RECIPE_FIELDS`).
- **Publication is direct, moderation after the fact.** Content waits in the
  review queue (`review_pending_since`) until an admin looks; a suspension needs
  a 15–500 character reason the chef reads as written.
- **Suggestions and offers**: an unowned, unoffered, published row is a
  suggestion every chef can adopt (a draft copy, audited as consent); an offer is
  visible to one chef, who takes the row over by accepting. Admins never set an
  owner.
- **Recipe versions**: `meals.recipe_version` goes up on every recipe change; a
  booking pins the version it cooks from (`booking_meals.recipe_version`) and the
  content is kept in `meal_recipe_versions`, so the fiche and the shopping list
  always agree. Recettes lot 3: pinned, with the dish's allergens of that
  moment (`booking_meals.allergens_snapshot`, `pinned_at`), in the same
  transaction that writes the menu (booking created, dishes changed, a
  conflicting dish replaced); a booking from before lot 3 is pinned on first use
  of the fiche or the shopping list.
- **Menu freeze (lot 3)**: from 72 h before the start the dishes no longer
  change (`409 MENU_FROZEN`, with `frozenSince`), computed from `startsAt`.
  The allergy-conflict replacement still goes through; an admin may still
  change them (`menuFrozenOverride` in the audit log); the chef's re-pin is
  refused, and checks the client's allergies again before the freeze.
- **The batch cooker sets the dishes** (MajorD, 17/12): `PUT /chef/bookings/:id/meals`,
  on a pending or confirmed prestation until the freeze, their published dishes, the
  offer's count. The client is notified (`booking.meals_changed`), not asked; a dish
  in allergy conflict or unverified stays the client's to accept. The price does not
  move, and a dish kept keeps the portions set in the shopping list (any role).
- **Late confirmation** (MajorD, 15/12): a prestation confirmed late
  (`concluded_at`, else `created_at`) is not frozen on arrival. Its dishes keep
  24 h after the confirmation and its shopping list 12 h, never past 12 h before
  the start, nor earlier than the usual 72 h / noon the day before
  (`lateDeadline` in `menu-freeze.rules.ts`, used by `frozenSince` and
  `shoppingDeadline`). Accepting a proposal sets `concluded_at`.
- **Delays adjustable without a deploy** (MajorD, 15/12): `platform_settings` rows
  `freeze_delays` (`menuFreezeHours`, `lateMenuGraceHours`, `lateListGraceHours`,
  `floorHours`) and `proposal_delays` (`answerHours`, `cutoffHours`,
  `minLeadHours`), written from the Supabase notebooks « Délais de gel et de
  proposition ». `DelaySettingsRefresher` reads them every minute into the
  synchronous rules; a missing or invalid field keeps its default.
- **Allergies warn, the client decides** (decision of 29/11): a menu still needs
  the client's answer to the allergy question (`ALLERGIES_NOT_DECLARED`). A dish
  holding a declared allergen, or whose allergens are not verified, is refused
  until the client names it in `acknowledgedMealIds`; the date is kept on that dish
  (`booking_meals.allergy_ack_at`) and audited without the allergen. It covers
  neither an allergy declared since nor an allergen the dish did not hold. Only the
  client can accept, never a batch cooker or an admin.
- **An offer's own prices** (decision of 29/11): a batch cooker sets the people and
  the portions of each dish an offer covers, and what one more costs
  (`service_offers.included_persons`, `extra_person_cents`, `included_portions`,
  `extra_portion_cents`). Null follows `booking_supplements`, and leaves portions
  free. A person paid in addition brings their own portions (`coveredPortions`).
  Fronts read `supplements` on an offer and `GET /service-offers/:id/price`; they
  never add anything up.
- **« À manger avant » and conservation (lot 3)**: each dish's date is the
  prestation day plus the pinned recipe's fridge days, or the chef's
  (`booking_meals.eat_before`, every change kept in
  `booking_meal_date_changes`), until 24 h after the end. Past
  `/admin/settings/fridge-alert` days (4 by default) it alerts, never blocks.
  The client reads the conservation sheet (JSON and PDF) once `delivered`, and
  is told then (`conservation.ready`).
- **Shopping list, lot 4**: a change of dishes recomputes the list and, when the
  client already had one, sends it again at once before the deadline
  (`shopping_list.updated`). « Courses faites » is
  `POST /chef-missions/:id/groceries/validate`, with an optional receipt total
  (`bookings.groceries_validated_at`, `groceries_amount_cents`; no payment before
  lot 6). `ShoppingRemindersCron` (hourly, in-app only, each claimed once on the
  booking): chef at J-4 while the list is not sent, client at J-2 while their
  final list is not back, and at the deadline the client is told the list is
  frozen and the chef reminded to shop. The client reads only the snapshot taken
  at send (`shopping_lists.sent_lines`, empty while `version` is 0); marks and
  chef replies answer that snapshot; `shopping_list.changed` (WebSocket) tells
  the other side to re-read. **When the client does the shopping** nothing is ever
  sent: they read the list live, corrections included, and are told once that it
  is ready (`shopping_list.ready`); the batch cooker has no `shopping` step
  (`SHOPPING_BY_CLIENT`).
- **Lot 6, groceries paid apart** (`modules/groceries`, decisions of 31/10, 11/11,
  16/11): one `grocery_runs` row per prestation the chef shops for. The mandate is
  accepted by the booking box (no Clerk reverification); the proof (model version
  `2.0` and its clauses in `mandate_rules`, maximum, SHA-256 of the mandate PDF, IP,
  browser) is written on the client's first `POST /me/bookings/:id/groceries/card`
  (SetupIntent, `…/card/confirm`). The Budget Courses is always the ceiling of
  `/admin/settings/groceries` (100 €). `GroceriesCron` (5 min, each step claimed by
  an UPDATE): the hold at the lock T-48h (PaymentIntent `capture_method: manual`,
  `on_behalf_of` + `transfer_data`, no application fee, `payments.purpose =
  courses`), the cancel deadline of the chef's message (`…/groceries/notice`, in-app
  + Brevo `BREVO_TPL_GROCERIES_NOTICE`; the silence confirms only with
  `silenceConfirms` on and the e-mail delivered per the Brevo webhook
  `POST /webhooks/brevo?token=BREVO_WEBHOOK_TOKEN`, else the client clicks), a
  refused hold not fixed by noon the day before (the client shops, an unpaid
  forfait leaves the booking), the capture 24 h after the receipts (exact total,
  rest released; safety capture 6 h before the hold expires), the settlement once
  the 48 h contests are decided. Contested lines are captured, then refunded with
  `reverse_transfer` if an admin upholds them. A chargeback (`grocery_disputes`) is
  borne by Lab's Food, then the admin names the fault: chef (transfer reversed),
  client (recovered by hand), platform. The chef may ask an instant payout, fee at
  their charge (taken as the capture's application fee, refunded if the payout
  fails). Every other payment read counts `purpose = service` only; a courses
  payment is never invoiced nor commissioned. URSSAF: the request shows the
  prestation and the forfait courses on two lines; `POST
  /admin/urssaf-payments/:id/reprise` (status 120) drops the commission or issues a
  credit note (`commission_invoices.kind = credit_note`, same LF-COM sequence),
  deducted from the next facture B. Relevé de débours: booking document
  `groceries-statement`; monthly chef statement `GET /me/chef/groceries/statement`.
  Integration test on a real database: `GROCERIES_IT_DB=… npx jest groceries.integration`.
- **Showcases and city pages** (decision of 02/12). Each approved batch cooker gets
  a public address the site serves at `/menu/{citySlug}/{slug}` and the chef shares
  on social networks: `chef_profiles.public_slug`, the first name and the first
  three letters of the last name (`camille-rou`, then `-2`…), given once and kept
  (`chef-slugs.ts`, on first listing or `/me`). `citySlug` is a zone page
  (`batch-cooker-sur-la-cote-d-azur`: depts 06 and 83; `batch-cooker-a-monaco`;
  `batch-cooker-a-montpellier`), else `batch-cooker-a-{town}` for a chef outside them
  (`domain/city-pages.rules.ts`). `GET /chefs/by-slug/:slug` is the showcase,
  `GET /city-pages` the pages with their counts, the area each covers (declared towns
  only, `pageArea`) and every address (sitemap, « Nos villes », « Plan du site »),
  `GET /menus/week?cityPage=` a page's cards; `/me` gives the chef `slug` and `citySlug`.
- **Where a batch cooker goes** (MajorD, 29/12): `chefCovers` (`dishes/chef-area.ts`) is the
  one answer: a commune within `serviceRadiusKm` of their own town (centre to centre, as the
  crow flies), or covered by a zone they declared. Read by `GET /chefs`, `/menus/week`
  (`city`, and `q` when it is a town's name or a postcode) and `POST /quotes`. City pages
  keep to the declared towns. Centres: `src/assets/communes-centres.json`
  (`node scripts/communes-centres.mjs`), then the weekly refresh.
- **Photos** on Cloudflare R2 (`R2_*`), presigned like KYC documents; without R2
  the photo routes answer 503.

| Actor                             | Routes                                                                                                                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public                            | `GET /menus/week`, `GET /city-pages`, `GET /chefs/by-slug/:slug`, `GET /chefs/:id`, `GET /chefs/:id/showcase`, `GET /referentials/{allergens,diets,dish-categories}`                                                                                                                                                             |
| Chef                              | `/me/dishes[/:id][/publish\|unpublish\|photo/…]`, `/me/menus[/:id][/publish\|unpublish]`, `GET\|PUT /me/showcase/weeks`, `GET /me/suggestions`, `POST /me/suggestions/:id/adopt`, `GET /me/offers`, `POST /me/offers/:id/{accept,decline}`, `GET\|PUT /me/chef/pantry-staples`                                        |
| Chef, admin, the booking's client | `GET /chef-missions/:id/shopping-list`, `GET .../dishes/:dishId/recipe-sheet` (client: once done), `GET .../conservation[.pdf]` (client: once delivered); chef only: `PUT .../shopping-list`, `POST .../shopping-list/reset`, `PATCH .../shopping-list/replies`, `POST .../recipes/repin`, `PUT .../dishes/:dishId/eat-before`, `POST .../groceries/validate` |
| Client                            | `GET /me/culinary-map`, `POST /me/bookings/:id/shopping-list/submit`, `PATCH /me/bookings/:id/shopping-list/marks`                                                                                                                                                                                                                                                            |
| Admin                             | `GET /admin/dishes[?review=pending]`, `GET /admin/dishes/custom-values`, `POST /admin/{dishes,menus}/:id/review`, `PATCH /admin/{dishes,menus}/:id/moderation`, `GET /admin/chefs/:id/{dishes,menus}`, `/admin/menus` (Lab's Food), `POST\|DELETE /admin/{meals,menus}/:id/offer` |

### Messaging

Conversations between a client and a batch cooker, and between any user and the
Lab's Food team. In-house (Stream was dropped): module `modules/messaging/`.

- **Two kinds.** `chef_client`: exactly one per (client, chef profile) pair,
  whatever the number of bookings. `support`: one per user; admins hold no
  participant row and answer as a shared inbox.
- **One access rule**: a conversation the caller does not take part in is `404`,
  on a read as on a write. The same `/me/conversations` routes serve clients and
  batch cookers.
- **One writer**: `MessagingService.postMessage` is the only place a message is
  stored, for participants and admins alike.
- **Contact details are masked when served, not when stored.** `messages.body` is
  always what was written; a detected phone number or email is served as `•••••`
  to both participants and the conversation is flagged for admins, who read the
  original. Detection (`domain/contact-detector.ts`) reads digits, French number words
  ("zéro six douze…"), "arobase / (at) / point" emails, and a number split over
  several messages (the sender's last 12 within 6 h; the earlier pieces are flagged
  and masked too). Deterrence, not a guarantee.
- **No release, ever**: a client and a batch cooker never get each other's phone
  or email, not even before the prestation. `counterpart.phone` is always `null`,
  `contactReleased` always `false`, `contactReleaseAt` always `null` (fields kept
  so existing front ends still parse the view).
- **Writable** while a booking between the two is pending or confirmed, and for 14
  days after a completed one; then `409 CONVERSATION_READ_ONLY`. Support threads
  are always open. Admins can write in a closed thread.
- **A `chef_client` conversation starts from a booking**: `POST /me/conversations`
  with a `bookingId`. Accepting an offer opens it too, through
  `MessagingService.ensurePair`.
- **Realtime**: listen-only WebSocket on `/ws`. First frame
  `{"event":"auth","data":{"token":"<Clerk token>"}}`, answered by
  `{"event":"ready"}`. No subscriptions: the server pushes each person their own
  conversations, and admins everything. Sockets are closed after an hour so the
  browser re-authenticates.
- **Redis is optional.** With `REDIS_URL`, the send rate limit (20 per minute per
  person) and the events are shared between instances. Without it both are
  in-process: fine for one instance, wrong for two.
- **Attachments**: private Supabase bucket `SUPABASE_MESSAGING_BUCKET`, signed PUT
  then `attachments: [{ uploadId, fileName }]` on the message, 5-minute signed GET
  to read. PDF, JPEG, PNG, WebP, 10 MB, 3 per message.
- **Unread counts** are stored (`conversation_participants.unread_count`,
  `conversations.admin_unread_count`) and moved by the send and read transactions.
- **Email**: `MessagingNotifierCron` (every 5 minutes) emails a participant whose
  messages stayed unread 10 minutes, once per burst (`BREVO_TPL_NEW_MESSAGE`).
  The email never quotes the message.
- **Audit**: an admin opening, writing in, or dismissing the flag of a
  `chef_client` conversation writes `conversation.read`, `.intervened`,
  `.flag_dismissed`.

| Actor                    | Routes                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client or batch cooker   | `GET\|POST /me/conversations`, `POST /me/conversations/support`, `GET .../unread-count`, `GET .../:id`, `GET\|POST .../:id/messages`, `POST .../:id/read`, `.../:id/attachments/…` |
| Admin                    | `GET /admin/conversations[?type=&filter=unread\|flagged&q=]` (`q` searches every thread), `GET .../counts`, `POST .../support`, `GET .../:id`, `GET\|POST .../:id/messages`, `POST .../:id/read\|unread`, `.../dismiss-flag` |

### Batch cookers in the back office (LF-0164)

`GET /admin/chefs`, `GET /admin/chefs/counts`, `GET /admin/chefs/:id`
(`modules/users/admin-chefs.*`). Read-only.

- **Built on `chef_profiles`, not on candidatures.** A profile created before the
  candidature flow, or by hand, has no candidature and is still listed. Accounts
  with `users.deleted_at` set are never listed.
- **`{id}` is `chefProfile.id`**, as for `/admin/chefs/:id/{dishes,menus,verification}`.
  Not the account id, not the candidature id.
- **One `state` per profile**, from `is_verified`, `is_active` and
  `auto_suspended_at`: `online`, `offline`, `suspended`, `pending`. `STATE_WHERE`
  is the single definition: the filter, the counts and the value on each row read
  it. `state=verified` is the first three together.
- **Zones** are read from the profile, and from the candidature while the profile
  has none (they are copied at approval). `region=` matches either.
- **The detail is deliberately thin**: the dossier and documents stay at
  `GET /admin/chef-applications/{application.id}`, the content at
  `/admin/chefs/:id/dishes` and `/menus`. No rating: there is no reviews module.
- **Quote assignment**: `PATCH /admin/quotes/:id` takes `assignedChefUserId` (a
  verified batch cooker's account id, `null` to unassign, else
  `422 CHEF_NOT_ASSIGNABLE`), and quotes come back with `assignedChef`.

### Custom requests and offers (BLK-10)

A client asks for a prestation that is not in the catalogue, a batch cooker
prices it, the client accepts: that creates the prestation. Module
`modules/quotes/` (`quotes.service` for the request, `quote-offers.service` for
the offers, `quote.views` for what each side reads, `domain/quote.rules` for the
pure rules).

- **The batch cooker prices, in what the client pays.** `POST /me/chef/quotes/:id/offers`
  takes `clientPriceCents`, VAT included (MajorD, 22/12); the net is derived. The former
  `netCents` still works (`client = net / (1 − rate)`), one of the two only
  (`PRICE_GIVEN_TWICE`). An offer stores its net, its rate and both client amounts, and
  is never recomputed. An admin can price in the batch cooker's name
  (`POST /admin/quotes/:id/offers`).
- **The commission is a setting**, not a constant: `platform_settings.commission_bps`
  (seeded at 1500), read through `PlatformSettingsService`, changed with
  `PATCH /admin/settings/commission` (0 to 5000, audited). The fronts read
  `GET /pricing-rules`. The tax credit (`TAX_CREDIT_BPS`, 50 %) is the law's, not ours.
- **Commission per tier** (MajorD, 22/12; `platform-settings/chef-tier-grid.ts`,
  `GET|PUT /admin/settings/chef-tier-grid`, audited). Pilote (`tier_1`), Atelier
  (`tier_2`), Master (`tier_3`): a rate on the clients of the showcase, a lower one on
  the clients the batch cooker brought, two subscription prices, and a welcome rate for
  the first days after approval (never above the tier's). `tier_4` is not decided and
  keeps the platform commission. **Off until an admin activates it**: until then the
  platform commission applies to everyone. The rate is kept on the offer
  (`quote_offers.commission_bps`) and on the booking (`bookings.commission_bps`, null:
  platform commission), so neither the grid, the tier nor the client's origin ever
  changes a prestation already booked. A client is « vitrine » unless an admin marks
  them (`PUT|DELETE /admin/chefs/:id/own-clients/:clientId`, table `chef_own_clients`).
  For a batch cooker `GET /pricing-rules` answers their own rates. The
  subscriptions are charged by `modules/chef-subscriptions` (see _Chef subscriptions_).
- **One offer at a time**, history kept: `uq_quote_offers_one_active` allows a
  single `sent|viewed` offer per request (`409 OFFER_ALREADY_ACTIVE`). Opening the
  request as the client turns `sent` into `viewed`. An offer past `validUntil` is
  `expired` by a cron every 10 minutes, and on the spot if someone tries to accept it.
- **Statuses** (`QUOTE_STATUS_HELP`): `submitted` → `quoted` → `accepted`, with
  `declined` (the client refused, the batch cooker may offer again),
  `chef_declined` (the batch cooker said no: the request loses its batch cooker
  and the team is emailed to reassign), `cancelled` (withdrawn by the client).
  `quoted` and `accepted` cannot be set by hand.
- **Who the request is with** is `quotes.assigned_chef_user_id`: set from the
  `chefProfileId` the client chose (verified and active, else
  `422 CHEF_NOT_AVAILABLE`), or by an admin (`PATCH /admin/quotes/:id`).
  `GET /admin/quotes?filter=needs_chef` lists the ones with nobody.
- **An offer cannot be accepted once its day has passed** (`OFFER_EXPIRED`) nor while the
  batch cooker is unavailable (`CHEF_NOT_AVAILABLE`); `validUntil` never goes past the start.
- **Acceptance creates the booking**, in one transaction: a `confirmed` booking at
  the client price, on the offer's date and slot (`sessionWindow`, Paris hours), on a
  hidden "Prestation sur-mesure" line of the batch cooker, reference `LF-SM-…`
  from the request's `DEM-…`. `quotes.booking_id` is unique: one request, one
  prestation. Then, best-effort, the two get a conversation and the recap email.
  **No payment is taken here**: it comes after the prestation (FLOW-03).
  The booking is `shoppingByClient: true` (decision of 15/11: on a custom prestation
  the client shops, no débours mandate, no list reminder to the batch cooker).
- **An hour, not a half-day** (MajorD, 30/12): `startTime` on a request, `proposedStartTime` on
  an offer, 08:00 to 19:45 by quarter hour, 4 hours long (`START_TIME`, `sessionHours` in
  `quote.rules.ts`). `timeSlot` is still accepted, and filled from the hour, for installed
  apps. Fronts read `startTime`/`endTime`, given for old requests too.
- **Dishes in an offer** (decision of 15/11). Only the batch cooker adds them, in
  `POST …/:id/offers`: `dishIds` (their published dishes), `menuIds` (their
  published menus, each bringing its dishes) and `expressDishes`, at most 30 in all
  (`quote_offer_dishes`, read menus first, then dishes, then express ones).
  - **Express dishes** (« plats express »): name, description, the allergens the
    batch cooker knows of, no recipe. Stored as `meals` rows with
    `express_quote_id` set: out of `GET /me/dishes` and never public. They can be
    put again in a later offer on the same request.
  - **Allergies**: `offer.allergy` runs the lot 1 check (client profile + the
    request's words) on the offer's dishes. A conflict or an unverified dish (an
    express dish never is) **warns, never refuses**: both sides are invited to talk,
    `POST /me/conversations` with `quoteId` opens the pair thread before
    acceptance, writable while a request between them is open
    (`submitted`, `in_review`, `quoted`, `declined`).
  - **Acceptance** copies the dishes into `booking_meals` (portions = persons) and
    pins them (`pinRecipes`) in the same transaction.
  - **Keep or drop** (`GET /me/express-dishes`, `POST /me/express-dishes/:id/decision`):
    once no offer with the dish waits for the client and no prestation with it is
    still to cook. `kept`: an ordinary draft in « Mes plats », completed and
    published under the usual rules. `dropped`: archived; the bookings keep it.
    Delivering a prestation with undecided express dishes notifies the batch
    cooker in-app (`express_dish.decide`).
- **Free offer** (MajorD, 14/12): `POST /me/chef/quotes`. The batch cooker
  writes what a client writes in a request (title, day, slot, persons, dishes,
  cuisine, brief, no diets) and prices it in the same call, for a client they
  know (booking, conversation or request). It is a request with
  `proposedByChef: true` and its offer on it, at the client's profile address;
  the client answers it like any offer. A refused offer deletes the request;
  withdrawn or expired, a free offer is `cancelled`, not sent back to `submitted`.
- **What a batch cooker sees**: the town and a short client name until the offer
  is accepted, the street and contact details after. A client never sees the net
  nor the rate. Why a batch cooker declined is for admins only.
- **Emails**, all best-effort: `BREVO_TPL_QUOTE_REQUEST_CHEF`,
  `BREVO_TPL_QUOTE_NEEDS_CHEF_ADMIN` (to `CONTACT_NOTIFICATION_EMAIL`),
  `BREVO_TPL_QUOTE_OFFER_CLIENT`, `BREVO_TPL_QUOTE_OFFER_DECLINED_CHEF`,
  `BREVO_TPL_BOOKING_CONFIRMED` (one template, client and batch cooker).

| Actor        | Routes                                                                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Signed in    | `GET /pricing-rules`                                                                                                                |
| Client       | `POST /quotes`, `GET /me/quotes`, `GET\|DELETE /me/quotes/:id`, `POST /me/quotes/:id/offers/:offerId/accept\|decline`               |
| Batch cooker | `GET\|POST /me/chef/quotes` (POST: free offer), `GET …/:id`, `POST …/:id/offers`, `POST …/:id/offers/:offerId/withdraw`, `POST …/:id/decline`                |
| Batch cooker | `GET /me/express-dishes`, `POST /me/express-dishes/:id/decision`                                                                    |
| Both sides   | `POST /me/conversations` with `quoteId`: talk before an offer is accepted                                                           |
| Admin        | `GET /admin/quotes[?status=&filter=needs_chef]`, `GET\|PATCH …/:id`, `POST …/:id/offers`, `GET\|PATCH /admin/settings/commission`   |

### Paying a prestation (FLOW-03)

Module `modules/payments/` (card, CESU, commission invoices, Stripe Connect, SEPA
mandate, ported from `feat/payment-cesu-prefinanced`) plus `booking-payments.*`
(payment options, URSSAF immediate advance) and `modules/stripe-webhooks/`.

- **A prestation is paid after it took place.** `payment-rules.ts` is the single
  rule: a `confirmed` booking is payable once `endsAt` has passed
  (`409 BOOKING_NOT_DUE` before), a `pending` one at once (paying confirms it), a
  `cancelled` one never. The booking status does not change when a confirmed
  prestation is paid: "paid" is read from its payments (`bookingCoverage`).
- **The screen asks one route**: `GET /me/bookings/:id/payment-options` gives the
  state (`not-due`, `due`, `processing`, `paid`, `failed`), the amounts and the
  methods this client can use with this batch cooker. A method the batch cooker
  does not take is left out; `dueNowCents` is computed here, never in the browser.
- **What a batch cooker takes** (`chef-cesu-info.ts`): card, always: the SAS
  charges it, and a net that cannot reach a Stripe account not ready yet is transferred by
  `ChefPayoutsCron` (hourly) once it is; CESU (paid to the platform's
  `CESU_PLATFORM_NAN`, never to the batch cooker) and the immediate advance (under
  the SAS SAP number) when the batch cooker takes them: `chef_profiles.cesu_enabled`,
  `immediate_advance_enabled`, on by default, set with
  `GET|PATCH /me/chef-profile/payment-methods` (MajorD, 08/12; later gated by tier).
  Under `LEGACY_INVOICING_ENABLED` the former opt-in, habilitation and SEPA mandate
  apply instead.
- **Card**: `POST /payments/checkout-session` returns a Stripe Checkout `url`. A
  destination charge: the batch cooker receives the amount less the commission,
  withheld by Stripe. The amount is recomputed (`409 AMOUNT_MISMATCH`), return URLs
  must be on our own sites, a second click gets the same page. The intent of a
  Checkout page is unknown when the row is written: it carries
  `metadata.paymentId` and `paymentOfIntent` attaches it on the first webhook.
  `POST /payments/intent` (Stripe.js) remains for an embedded form.
- **CESU**: the client declares (`POST /payments/cesu`), the batch cooker confirms
  receipt, and only then is that part paid. The rest goes by card.
- **Immediate advance**: `POST /bookings/:id/settle` charges nothing. The request
  goes to URSSAF through `UrssafGateway`, the one door to URSSAF, and the
  prestation is `processing` until the answer. Refused: the payment fails and the
  prestation is due again. It exists per client **and** batch cooker
  (`urssaf_links`).
- **URSSAF is simulated** (`URSSAF_GATEWAY`: `disabled` by default, `simulated`
  refused beside a live Stripe key: the test deployment runs with
  `ENVIRONMENT=production` too, so the environment name cannot be the guard). While simulated an admin answers in URSSAF's place, and
  each answer is audited. The live gateway replaces `UrssafGateway` and feeds
  `BookingPaymentsService.recordUrssafOutcome`; nothing else moves.
- **URSSAF actions on one client** (MajorD, 28/12; `urssaf-client-actions.service.ts`, routes
  under `/admin/urssaf/clients/:userId`): `GET …/check` (what URSSAF would refuse, field names
  only), `POST …/register` (010; URSSAF down: `registration_requested_at` keeps it for the
  30-minute job, which also follows registered clients without a link), `…/refresh` (020),
  `…/ask` (reminder by e-mail and bell, once an hour), `PUT …/dossier`. An admin corrects
  punctuation, spaces and address lines at once; anything else needs `clientAgreed`
  (`domain/urssaf-correction.rules.ts`); never the bank account, nor once registered. The audit
  row (`urssaf.dossier_corrected`: who, fields, agreement, never the values) is written in the
  same transaction as the change, and the client is told.
- **The commission of a prestation born from an offer is the offer's**
  (`commission-policy.ts`): client price less the batch cooker's net, VAT inside,
  pro rata on a partial payment. It is never recomputed from today's rate, or the
  batch cooker would not get the net they were shown. Other bookings take the
  admin's rate. On card Stripe withholds it; on CESU and immediate advance the
  money never crosses the platform, so it is invoiced and debited by SEPA.
- **Money that goes back** (`payment_incidents`, `payment-incidents.service.ts`): a refund,
  an URSSAF reprise (status 120) or a bank dispute writes one row, once per event at its
  source. **A refund always takes the same share off the batch cooker's net**, whoever is
  at fault (MajorD, 27/12): the payout not paid yet is recomputed, the transfer already
  made is reversed, and what cannot be is `recoveryStatus: pending`, to take back by hand.
  A lost dispute is advanced by Lab's Food until the team names who bears it
  (`POST /admin/payment-incidents/:id/fault`, `chef` or `platform`, said once; MajorD,
  27/12): `chef` takes their share back the same way. A refunded booking
  does not become payable again (`COVERING_PAYMENT`, `keptCents`): count what was kept,
  never `succeeded` alone. The team records the credit note's number and the recovery.
- **A saved-card charge without an answer** (crash, Stripe timeout) stays `pending` and is
  looked up at Stripe by the next run (`recoverSavedCardCharges`): never start a second one.
- **One card page at a time** (`card-attempts.ts`): opening a page, charging the saved card,
  choosing the immediate advance or waiving a cancellation fee first closes at Stripe every
  attempt still payable, a refused one included (its page stays open 24 h). Stripe silent:
  `503`, nothing is opened. A payment beyond what was due, or on a cancelled booking or a
  waived fee, is settled and the team is emailed (`payment.overpaid`) to refund it in Stripe.
- **An unpaid commission stops new work, not payments**: a batch cooker with an
  exhausted commission debit cannot send an offer or be booked
  (`409 COMMISSION_UNPAID`); a client can always pay a prestation already done.
- **A status forced from the console** (`PATCH /admin/bookings/:id`) out of `pending` also accepts the
  request (`accepted_at`, `concluded_at`): without them the price is never charged after the session.
- **A prestation is created two ways.** An accepted offer makes it `confirmed`,
  paid after it took place. `POST /me/bookings` (client), `POST /chef/bookings`
  (for a client the batch cooker already knows) and `POST /admin/bookings`
  (availability not checked, audited) make it `pending`, priced on the server:
  paying it confirms it, and unpaid it holds the slot 72 h before it is
  cancelled (both sides told, bell and e-mail). **Except a batch cooker's** (`POST /chef/bookings`, MajorD 15/12): it
  is a proposal (`bookings.proposal_accept_by`) the client accepts
  (`POST /me/bookings/:id/proposal/accept`, booking boxes in the body) or declines
  (`…/proposal/decline`) within 72 h, cut 12 h before the start (24 h ahead at
  least, `PROPOSAL_TOO_LATE`). Accepted, it is `confirmed`, `payment_method` null,
  `proposal_accepted_at` set, and paid after the session; unanswered, the hourly
  hold job cancels it. Nothing is payable before the answer. A client booking with `paymentMethod` is a CGV V1 request instead:
  card saved, the batch cooker accepts within 48 h, charged after the session. See _Booking lifecycle_ in [`docs/architecture.md`](docs/architecture.md).

- **Late cancellation** (CGV art. 16, MajorD 16/12 and 17/12; `domain/late-cancellation.rules.ts`,
  `booking-cancellations.service.ts`, `payments/cancellation-fees.service.ts`). A confirmed
  prestation the client cancels inside the 48 h before the start owes 50 % of its price (100 %
  under 24 h); nothing before, nothing on a pending booking, nothing while the client can still
  withdraw. **The batch cooker never pays the client** when they cancel (MajorD 17/12): their
  cancellation owes nothing. An admin cancelling for the client passes
  `cancelledOnBehalfOf: client` (terms read first with `GET /admin/bookings/:id/cancellation-terms`);
  for the batch cooker or on Lab’s Food's own call nothing is owed. The client's screen reads
  `GET /me/bookings/:id/cancellation-terms` (HT, VAT rate, TTC) and sends the amount back as
  `acknowledgedCancellationCents` with `status: cancelled`, else `409
  CANCELLATION_FEE_NOT_ACKNOWLEDGED`. The fee (`booking_cancellation_charges`, one per booking)
  is written in the cancelling transaction and settled « comme une prestation » (payment
  `purpose = cancellation_fee`, card on the SAS, VAT 10 %, invoice with no tax credit,
  commission withheld, net paid out in the autofacture), charged on the saved card at once;
  refused or no card: `POST /me/bookings/:id/cancellation-fee/checkout`. Never counted in what is
  left to pay, the fiscal attestation or URSSAF. **Serious and legitimate reason** (art. 16.5,
  MajorD 17/12): the client cancels with `seriousReason`, the fee is held 5 days
  (`hold_until`, `claimed_reason`, bell `booking.cancellation_fee_on_hold`) while they send their
  proof; `POST /admin/cancellation-charges/:id/waive` lifts it (a paid fee is refunded in full),
  otherwise the hourly job (`chargeHeld`) charges the saved card. An admin cancelling for the
  client may lift it at once with `cancellationFeeWaivedReason`.

- `GET /admin/dashboard` counts as revenue the money received net of refunds, by VAT rate.
- `GET /admin/attention` feeds the bell of the console: one number per queue that waits for
  the team, counts only. A new queue that needs a person adds its count there.
- **A booking sent twice** makes one booking: `requestId` (optional uuid) on the creation
  routes, unique per client; the second call answers the booking already created.
- Test on a real database: `PAYMENTS_IT_DB=… npx jest money-safety.integration`.

| Actor        | Routes                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public       | `GET /chefs/:chefProfileId/cesu-info`                                                                                                              |
| Client       | `GET /me/bookings/:id/payment-options`, `GET …/payment-status`, `POST /payments/checkout-session`, `POST /payments/intent`, `POST /payments/cesu`, `POST /bookings/:id/settle`, `GET\|POST /me/urssaf-links`, `GET\|PUT\|DELETE /me/urssaf-dossier` (manual mode), `GET /me/fiscal-attestations/:year` |
| Batch cooker | `GET /me/chef/cesu-payments`, `POST …/:id/confirm\|reject`, `GET /me/chef/commission-invoices`, `…/stripe-connect/*`, `…/sepa-mandate*`, `GET\|PATCH /me/chef-profile/sap` |
| Admin        | `GET /admin/urssaf/{overview,clients,requests[/:paymentId],calls}`, `POST /admin/urssaf/refresh` (console's URSSAF page), `GET /admin/urssaf-links`, `POST …/:id/decision`, `GET …/:id/dossier` (audited), `GET /admin/urssaf-payments`, `POST …/:id/transmitted` (manual mode), `POST …/:id/outcome`, `/admin/cesu-payments*`, `/admin/commission-invoices*`, `GET /admin/payment-incidents[?filter=open\|all]`, `PATCH …/:id`, `POST …/:id/fault`, `/admin/fiscal-attestations*`, `PATCH /admin/chefs/:id/sap-external-status`, `GET /admin/chefs/:id/transactions`, `POST /admin/chefs/:id/commissions/collect` |
| Stripe       | `POST /webhooks/stripe`                                                                                                                            |

### Regular sessions (MajorD, 27/12)

Folder `modules/bookings/series/`, pure rules in `domain/series.rules.ts`. A client repeats a
prestation every 1, 2 or 4 weeks, same weekday, same Paris hour (CGV 5.3).

- **A held slot is not a booking.** `booking_series_dates` keeps the next 4 weeks free on the
  batch cooker's calendar (exclusion constraint included); nothing is owed, nothing is asked.
  A date becomes an ordinary booking request once the client confirms it, through
  `BookingsService.create`: the batch cooker accepts **each** session, and every rule of a
  booking applies (boxes ticked every time, débours mandate included, withdrawal, payment).
- **Confirming repeats the session before** (dishes, people, address, method, card) unless the
  body says otherwise; never the boxes. A dish that is gone is refused until replaced;
  `POST …/dates/:id/menu` asks Artemis for a proposal, without a model call.
- **Clock** (`SeriesCron`, hourly): asked at J-10, reminded at J-7, held until the end of J-5,
  then freed without a fee. It also holds the next dates, tells the client when the batch
  cooker is no longer free, and ends a series whose first card was never saved.
- **An unpaid session** (over for 2 days) stops the next confirmation (`409 SERIES_UNPAID`).
- **The batch cooker** can offer another date on a pending request (the request closes, the
  date is held at the new time, the client confirms it) and can stop keeping the slot.
- **Setting** `booking_series` (`GET|PUT /admin/settings/booking-series`): **off by default**.
  Off, no new series starts; the running ones go on. Delays come from there.
- The Sunday menu (`PreparedMenuCron`) skips a client with a running series. Archiving
  either account ends it.
- Test on a real database: `SERIES_IT_DB=… npx jest series.integration`.

| Actor        | Routes |
| ------------ | ------ |
| Client       | `GET /me/booking-series[/preview]`, `GET …/dates/:id`, `POST …/dates/:id/{menu,confirm,skip}`, `PATCH …/dates/:id`, `POST …/:id/{pause,resume,stop}`; `repeat` on `POST /me/bookings` |
| Batch cooker | `GET /chef/booking-series/:id`, `POST …/:id/stop`, `POST /chef/bookings/:id/other-date`; `held` on `GET /chef/agenda` |
| Admin        | `GET /admin/clients/:id/booking-series`, `POST /admin/booking-series/:id/{pause,resume,stop}`, `GET\|PUT /admin/settings/booking-series`, `GET /admin/bookings?series=regular\|single` |

### Chef subscriptions (MajorD, 22/12)

Module `modules/chef-subscriptions/`: « Mon palier » in the batch cooker's space. The rules
are pure (`domain/subscription.rules.ts`), the payments in `subscription-billing.service.ts`.

- **Charged by the API, month by month**, on the card saved at the first payment (Stripe
  Checkout, then off-session PaymentIntents, `metadata.purpose = chef_subscription`): no
  Stripe Billing. The money goes to the platform account. One row per payment
  (`chef_subscription_charges`).
- **One invoice per payment.** `INVOICING_MODE=upload` (until an approved e-invoicing
  platform is connected): the API issues none, an admin uploads the PDF with its number and
  date (console, Transactions, « Factures batch cookers »), kept in the invoices bucket
  under `subscriptions/`; a number is unique across every kind of invoice. `generated`:
  `LF-ABO-<year>-NNNN`, content frozen, PDF drawn on demand (`SAS_VAT_NUMBER` prints the
  SAS's VAT number). An issued `LF-ABO-` invoice is never replaced by an upload.
- **Monthly statement** (`chef_monthly_statements`, `MonthlyStatementsService`, daily at
  08:00 Paris): for the month that ended, the payouts made, the commissions kept and the
  subscription, totals only. A recap, never an invoice. Written once, told in-app
  (`chef_statement.ready`) and by e-mail (`BREVO_TPL_CHEF_MONTHLY_STATEMENT`, tried again the
  next morning if it did not leave). No activity, no statement.
- **The price is frozen** on `chef_subscriptions` when they subscribe: the grid can change
  without touching it. The grid cannot be switched off while someone pays
  (`409 GRID_HAS_SUBSCRIBERS`), and nobody can subscribe while it is off (`TIER_GRID_OFF`).
- **Going up** starts once paid, less the unused days of the month, with a new 12-month
  commitment if chosen (compulsory while one is running, `COMMITMENT_RUNNING`). **Anything
  else is scheduled**: end of the commitment, or of the month paid; it can be given up
  before. `tier_1` ends the subscription. Past the 12 months it goes on month by month at
  the same price.
- **Pause** (`chef_profiles.paused_at`): tier 1, `is_active` false, nothing charged, months
  of commitment kept aside. Only the batch cooker undoes it: neither the dossier job nor
  `PATCH /admin/chefs/:id/verification` does (`409 CHEF_PAUSED`). Resuming charges a month,
  unless the one already paid is running; the dossier decides if the storefront comes back.
- **A refused month** is told once in-app, tried again after 3, 7 and 14 days, then waits
  for `POST …/pay`. The next months wait for it; the tier does not move by itself.
- **An admin only records a plan** (`PATCH /admin/chefs/:id/tier` with `plan`), without
  charging it, and not on someone who pays (`SUBSCRIPTION_BILLED`) or is paused.
- A deleted account is never charged again. `ChefSubscriptionsCron` runs every hour.
- Test on a real database: `SUBSCRIPTIONS_IT_DB=… npx jest chef-subscriptions.integration monthly-statements.integration`.

| Actor        | Routes                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Batch cooker | `GET /me/chef/subscription[/preview]`, `POST …/change\|pay\|confirm\|pause\|resume`, `DELETE …/scheduled`, `GET …/invoices/:id/pdf`, `GET /me/chef/statements[/:month/pdf]` |
| Admin        | `PATCH /admin/chefs/:id/tier`, `GET /admin/subscription-invoices[?month=]`, `POST …/:id/upload-url`, `PUT …/:id`, `GET …/:id/pdf` |

### Promo codes, referral and gift cards (MajorD, 18/12 and 23/12)

Module `modules/codes/`. `CodesCoreModule` (codes, balance, attempts) is what bookings,
custom requests and candidatures import; `CodesModule` holds the routes, the sale and the
clock. Pure rules in `domain/`.

- **Lab’s Food pays the reduction.** It comes off the total TTC (`bookings.discount_cents`,
  `amount_ttc` is the reduced total) and off the commission; the batch cooker's net is
  worked out on the price before it (`netPrice`, `discountShare`). URSSAF, the invoice and
  the tax credit use the reduced price. Never more than half the total: the batch cooker is
  paid from the payments.
- **Three switches, off by default** (`platform_settings.codes_online`, MajorD 30/12): referral,
  promo codes, sale of gift cards. Off, a code answers `CODE_NOT_VALID` (team included) and
  `POST /gift-cards` `409 GIFT_CARDS_NOT_SOLD`; a reduction already earned, a card already sold
  and a card issued by the team still work. The fronts read `GET /codes/online` and hide the rest.
- **One code per booking**, promo or referral, on top of a gift card, for the clients of the
  showcase only (`CODE_OWN_CLIENT`). A client brought by a batch cooker's code counts as a
  showcase client for that session. Rates and values are kept on `booking_discounts`.
- **Referral** (`referral_codes`, one per person): the friend's reduction on the first
  session, the sponsor's (`code_grants`) once that session is paid. A batch cooker sponsor or
  referee is let off a share of the commission (`bookings.commission_relief_bps`), a sponsor
  on one prestation a month. Rates: `platform_settings.referral_rates`, with periods.
- **Gift cards** (30 to 300 €, 6 months, several uses, `gift_cards`): the code is never
  stored nor shown, only its hash and last four characters; `GIFT_CARD_SECRET` works it out
  again for the e-mail. **If that secret leaks, replace it**: within 10 minutes
  (`renewCodes`) every card not yet on an account gets a new code by e-mail and the former
  one stops working; a card already on an account is untouched. Attached to one
  account. The balance is set aside at booking (payment `carte_cadeau`, `pending`), settled
  once the session took place, given back on a cancellation. What is left goes by card, CESU
  or immediate advance, and only that part is sent to URSSAF, invoiced and gives a tax
  credit. VAT is due at the sale. Refund: 14 days, unused.
- **Guessing**: five wrong codes per account (30 per IP, kept hashed), then 15 minutes
  (`429 CODE_ATTEMPTS_BLOCKED`). One answer for unknown, stopped, over and used up.
- `CodesCron` (10 minutes): settlement, referrals, codes of cancelled bookings, e-mails of
  the day, expiry reminder and expiry.
- Test on a real database: `CODES_IT_DB=… npx jest codes.integration`.

| Actor        | Routes |
| ------------ | ------ |
| Public       | `GET /codes/online`, `POST /gift-cards`, `GET /gift-cards/confirm` |
| Client       | `GET /me/codes`, `POST /me/gift-cards`, `POST /me/checkout/price`; `promoCode`, `skipReduction`, `useGiftCard` on `POST /me/bookings` |
| Batch cooker | `GET /me/chef/codes`; `referralCode` on `POST /chef-applications` |
| Admin        | `/admin/promo-codes` (`/stats`, `/gains`, `/:id/stop`), `GET /admin/referrals`, `GET\|PUT /admin/settings/referral-rates`, `GET\|PUT /admin/settings/codes-online`, `/admin/gift-cards` (`/stats`, `/:id/refund`), `GET\|POST /admin/clients/:id/codes` (`/preview`, `/unblock`) |

### Weekly menu and Artemis assistants

Modules `meal-plans/` (the client's menu, its assistant, what Artemis remembers),
`household/` (« Mon frigo », statistics, memos) and `chef-assistant/` (the batch
cooker's side). Every model call goes through `AiGateway` with the poste
`planificateur`, so it shows in the console's « Budget Artemis » (`/budget-ia`), tagged
`role:client` or `role:chef`.

- **One rule for all of it: the model only reads text into JSON.** What dish, what
  quantity, what date, what total and the French sentences come from code. An answer
  that names a dish, a phrase or a client that does not exist is dropped (`ground…`).
- **Mistral only** (EU), Small every day, Large for the weekly reading. Without
  `MISTRAL_API_KEY_PLANIFICATEUR` (nor the bare key) nothing is read and the screens
  stay usable by hand: leaving the key out is how the assistants are kept off.
- **Nothing sent or read is stored or logged**: no message, no photo, no fridge list.
  An error is logged with its code and the ids, never the text.
- **Allergies are found by code** (`findAllergens`); a model may add one to what the code
  found in the client's own message to the assistant, never take one away. It is saved
  only once the client confirms it (`POST …/assistant/allergies`), and no dish moves
  before that. A dish holding a declared allergen, or whose allergens are not verified,
  is never proposed in a menu, and the dishes set aside are named.
- **Everywhere else, what touches an allergy, health or faith is not sent to a model**
  (`touchesHealth`, `mayBeRead`): the weekly reading, the batch cooker's prepared reply
  (a fixed text answers), the prepared offer and the summary of reviews drop those
  sentences first. No name, address or contact detail is added to what is sent.
- **One draft per client** (`meal_plans`, `uq_meal_plans_one_draft`): a batch cooker, one
  of their offers, their published dishes, never more than the offer's count
  (`409 MEAL_PLAN_FULL`). Booking it goes through `POST /me/bookings` like any other
  (`plan-booking.ts` attaches the draft and its « déjà chez moi » in the same
  transaction): same price, same allergy answers, same freeze.
- **« Mon frigo »**: the dishes of the past prestations, `booking_meals.eaten_at`. A dish
  leaves by itself when the next prestation is booked and its date has passed, or 7 days
  after its date; it is then « Retiré », never « Mangé ». The list shows 60 rolling days.
  No reminder is sent (MajorD, 22/12).
- **« Ce qu'Artemis retient »** (`client_taste_notes`): at most 40 notes of a few words,
  12 months, never the text they come from. Memos are read by code. Reviews and messages
  are read once a week, only with the client's consent (`taste_consent_at`, version
  kept); withdrawing it erases what came from them. `PreparedMenuCron` (Sunday, 8 AM
  Paris) prepares a menu for clients active in the last 60 days and tells them in-app;
  it books nothing and never replaces a menu the client touched in the last 14 days.
- **The batch cooker's side only drafts.** A reply and an offer are proposed, never sent.
  An offer's price comes from the client's budget or the batch cooker's own past prices,
  never from another batch cooker's. `GET /chef-missions/:id/client-tastes` answers only
  for a client who consented, on a prestation of theirs; there is no list of clients.
  The monthly « ce que disent vos clients » needs at least 2 clients and 3 comments,
  and names nobody.
- **Integration tests on a real database**:
  `MEAL_PLANS_IT_DB=… SUPABASE_DB_URL=$MEAL_PLANS_IT_DB npx jest meal-plans.integration household.integration chef-assistant.integration`.

| Actor        | Routes                                                                                                                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client       | `GET\|PUT\|PATCH /me/meal-plan`, `GET …/alternatives`, `PUT …/swaps`, `POST …/items`, `POST …/items/:itemId/replace`, `DELETE …/items/:itemId`, `GET …/groceries`, `PUT …/pantry`, `POST …/assistant[/photo\|/fridge\|/allergies]`          |
| Client       | `GET /me/fridge`, `PUT /me/fridge/:bookingId/:mealId`, `GET /me/household-stats`, `GET\|POST /me/memos`, `PATCH\|DELETE /me/memos/:id`, `GET /me/taste-memory`, `PUT …/consent`, `DELETE …/notes/:id`                                       |
| Batch cooker | `GET /me/chef/today`, `GET /chef-missions/:id/{session-plan,client-tastes}`, `POST /me/conversations/:id/draft-reply`, `POST /me/chef/quotes/:id/offer-draft`, `GET /me/chef/feedback`, `GET /me/chef/recipe-idea`, `POST …/recipe-idea/dismiss` |

### Phone notifications (web push)

Module `modules/push/`. A device subscribes from the settings of the site or of the console; it works in a
browser on Android and on a computer, and on iPhone only in the installed app.

- **Six topics** (`PUSH_TOPICS`: messages, requests, bookings, groceries, money, and `todo`
  for the team), one switch each in the settings of the site and of the console (MajorD,
  28/12). The choice belongs to the account (`users.push_muted_topics`), turning
  notifications on to the device. `PushService.send` is the one place that reads it.
- **What leaves**: a new message (`MessagingService`); a prestation confirmed and the reminder
  of the day before, 18:00 to 22:00 Paris (`BookingPushCron`, claimed on the booking:
  `confirmed_push_at`, `eve_push_at`); what reaches the bell (`BellPushCron`, every minute,
  claimed on `notifications.pushed_at`), worded in `domain/bell-notices.ts`: **a bell type
  that is not there never rings a phone**. Requests, offers, payouts and documents have no
  bell and are sent where they are e-mailed. `tellTeam` tells the admins.
- **A notice shows on a locked screen**: it says who wrote, never what, and nothing about
  allergies, addresses or amounts.
- **One row per device** (`push_subscriptions`), 10 at most per account, deleted when the
  push service answers `404`/`410`, at sign-out and when the account is archived. The
  endpoint must belong to a known push service (`isPushEndpoint`): the API calls it.
- **Best-effort**: `PushService.send` never throws. Without `VAPID_PUBLIC_KEY` and
  `VAPID_PRIVATE_KEY`, `GET /me/push` answers `publicKey: null` and the site offers nothing.
  Changing the pair cuts every device off until its owner turns the setting on again.

| Actor     | Routes                                                                       |
| --------- | ---------------------------------------------------------------------------- |
| Signed in | `GET /me/push`, `PATCH /me/push/topics`, `PUT\|DELETE /me/push/subscriptions` |

### Contact forms

The contact forms of the public sites (`labsfood.fr`, `batchcooking.labsfood.fr`)
and the admin inbox they feed. Module `modules/contact/`. Senders have no account.

- **Stored first, emailed second.** `POST /contact-messages` writes the row, then
  tells the team (`CONTACT_NOTIFICATION_EMAIL`, template
  `BREVO_TPL_CONTACT_RECEIVED_ADMIN`) without waiting: an email outage never loses
  a message. That email's Reply-To is the visitor.
- **Public, so rate-limited twice** (`CONTACT_RATE_LIMIT`): 5 per hour per IP
  (`ThrottlerGuard`) and 5 per hour per email address (counted from the stored
  rows, `429 TOO_MANY_MESSAGES`). A filled `website` field (honeypot) is answered
  `201` like a person and not stored.
- **A reply is emailed before it is recorded.** `POST …/reply` sends
  `BREVO_TPL_CONTACT_REPLY`; if the email does not leave, nothing is stored and
  the answer is `503 EMAIL_NOT_SENT`. `replied` cannot be set by hand.
- **Shared inbox**: one status per message (`new`, `read`, `replied`, `archived`),
  the same for every admin.
- **Legacy table**: `20261011120000_contact_messages` renames the unused
  `contact_messages` table and `contact_message_status` enum from
  `20250522130000_spec_domain` to `*_legacy`. Renamed, not dropped.

| Actor  | Routes                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------ |
| Public | `POST /contact-messages`                                                                                           |
| Admin  | `GET /admin/contact-messages[?status=]`, `GET …/counts`, `GET …/:id`, `PATCH …/:id`, `POST …/:id/reply`            |

### Protection against automated attacks

Module `modules/protection/` (MajorD, 28/12). Limits and levels: `domain/protection.rules.ts`.

- **Watch** (`AttackWatch`, every 10 minutes): refused requests, sign-ups, candidatures and
  contact messages of the last hour. Past a level, the team is e-mailed, once per kind every
  6 hours.
- **Attack mode**: 24 hours, then off by itself. Candidatures are kept in
  `held_chef_applications` (`status: held`, no account, no e-mail, erased after 180 days),
  contact messages arrive without an e-mail, Artemis answers no account under 7 days old and
  those accounts get 60 requests a minute instead of 300. Never applies to admins or verified
  batch cookers.
- **Blocked account** (`users.blocked_at`): every request answers `403 ACCOUNT_BLOCKED`, within
  30 seconds. A batch cooker's showcase goes offline. No prestation is cancelled. The reason
  is for the team, never sent to the person.
- **Artemis, poste `planificateur`, per Paris day**: 100 calls per account, 20 for an account
  under 7 days old, 400 for all of those together (`429 AI_DAILY_LIMIT`).
- `/docs` and `/openapi.json` are off with `ENVIRONMENT=production` unless `API_DOCS_ENABLED=true`.

| Actor | Routes                                                                                                                                                                                                                                       |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin | `GET /admin/protection`, `PUT /admin/protection/attack-mode`, `GET /admin/blocked-accounts`, `POST /admin/users/:id/block\|unblock`, `GET /admin/held-applications`, `POST …/:id/open`, `DELETE …/:id` |

### Logging and debugging

Who does what between PostHog, Sentry, Railway logs and `audit_log`, the KPIs to follow and how to read each tool: [`docs/suivi-technique.md`](docs/suivi-technique.md).

- `LOG_JSON=true` (default in production) makes both the Nest app logs and the
  Fastify access logs JSON lines, which Railway's log explorer can filter by
  field. `LOG_LEVEL` sets verbosity.
- Every response carries `x-request-id` (honouring an inbound one from the
  proxy). The same id is written to `audit_log.request_id`.
- `audit_log` is the compliance journal **and** the debugging trail: document
  reads, decisions, approvals, suspensions, and failures (`outcome = 'failed'`,
  error in `metadata`). Railway log retention is short and cannot be queried by
  candidature; this can:

```sql
SELECT created_at, actor_type, action, outcome, metadata
FROM audit_log WHERE subject_id = '<application uuid>' ORDER BY created_at;
```

- **Cron jobs carry an id too** (`runInJobContext`): `job-<name>-<8 hex>` is the
  `requestId` of every log line, audit row and URSSAF journal row of one run.
- **URSSAF** (`urssaf_calls`): every call to the API (010, 020, 050, 070, a refused
  token), answered or not, without its body: HTTP status, URSSAF's code and its
  message scrubbed of emails and identifiers, duration, attempts (renewed token,
  quota waits), `urssaf_request_id` (the `x-request-id` URSSAF's support asks for),
  `correlation_id` (the request or job run), the client and the payments it was
  about. Each call is also a Sentry breadcrumb. Kept 180 days. A request's status
  changes are on the payment (`metadata.urssafLastStatus`, `urssafStatusHistory`) and audited
  (`urssaf.payment_status`), its retries counted (`metadata.transmitAttempts`);
  a client's last 020 answer is on the dossier (`transmission_state`) and each
  change audited (`urssaf.transmission_status`).

```sql
SELECT at, operation, http_status, error_code, error_message, attempts, urssaf_request_id
FROM urssaf_calls WHERE '<payment uuid>' = ANY(payment_ids) ORDER BY at;
```

### Rate limits, replicas and compatibility

- **Rate limits** are counted in Redis (`RedisThrottlerStorage`; in memory without it):
  300 a minute per route and per account, or per IP when signed out (`caller-tracker.ts`).
  Mobile operators share one IP between many people, so never limit a signed-in route by
  IP. `ThrottlerGuard` applies **every** named limit: a public read needs
  `@SkipThrottle({ payments: true })`, or `payments` (20 a minute) wins.
- **Several replicas**: a scheduled job claims its rows with an `UPDATE`, or takes a lease
  (`withJobLease`). See _With several replicas_ in [`docs/deploy/railway.md`](docs/deploy/railway.md).
- **An answer never loses a field, a request never gains a required one**: installed apps
  cannot be updated from here. Rules and CI check: [`docs/compatibilite-api.md`](docs/compatibilite-api.md).
- **Load test**, local only: `npm run load:test`, [`docs/ops/test-de-charge.md`](docs/ops/test-de-charge.md).

### Legacy tables renamed aside

The `20260920120000_chef_onboarding` migration renames the unused
`chef_applications` / `application_documents` tables (and the old
`chef_application_status` enum) from `20250522130000_spec_domain` to
`*_legacy`. They were never in `schema.prisma` and no code reads them, but they
collided by name. **Renamed, not dropped** — drop them once production is
confirmed empty.

`20260922120000_chef_account_at_submission` follows it: the account now exists
from submission, so it drops the candidate token columns, `approved_user_id`
and `chef_documents.application_id`, and makes `chef_documents.chef_profile_id`
NOT NULL. That last step fails on purpose if a candidature-era document has no
chef profile, rather than deleting an identity document silently.
