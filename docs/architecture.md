# Backend architecture

This document describes the **LF-BackEnd** API only. Product intent and route contracts come from `SPEC-BACKEND.md` and `SPEC-ADMIN-DASHBOARD.md` (API sections), which are not in this repo (see [Guiding specs](#guiding-specs)). Stack choices are in [../stack.md](../stack.md). The rules and routes of each delivered feature are in [../AGENTS.md](../AGENTS.md).

## Guiding specs

| Document                  | Backend scope                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `SPEC-BACKEND.md`         | Client/batch-cooking API, shared domain model, payments, notifications, stats                                 |
| `SPEC-ADMIN-DASHBOARD.md` | Admin REST surface (`/admin/*`), admin-only entities (Kossam, applications, contact, reviews, team, settings) |

> **Not in this repo.** Commit `559c4d6` (2026-10-13) removed both specs from `docs/`, together with
> `docs/evolution/platform-spec-alignment-evolution.md` and `docs/Revisions_followup.md`. The last
> committed copies: `git show 559c4d6^:docs/SPEC-BACKEND.md` (same for the others). Where they and the
> code disagree, Swagger (`/docs`) and [../AGENTS.md](../AGENTS.md) describe what is built.

Frontend apps (`batchcooking-web`, `labsfood-web`, the admin console) consume this API but are **not** documented here.

## Resolved implementation choices

| Topic             | Decision                                                                                             | Notes                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| ORM               | **Prisma**                                                                                           | `PrismaService` + `apps/prisma/schema.prisma`                                              |
| Auth              | **Clerk**                                                                                            | Sign-up and sign-in at Clerk; no password routes here; Clerk JWT on protected routes |
| Booking aggregate | **`bookings`**                                                                                       | Spec “reservation” maps to existing booking module/table naming                            |
| Chef role         | **`chef`** replaces `provider`                                                                       | E1 migration landed; `provider_id` columns kept for compatibility                          |
| Calendar / chat   | **In-house calendar** (`modules/calendar`), no external provider; chat is in-house (`modules/messaging`), Stream dropped | One thread per client and chef pair, plus support; see AGENTS.md                           |
| Tracking          | The module table below                                                                               | Gap list and delivery status; the former `platform-spec-alignment-evolution.md` is not in the repo |

## Services in this repo

| Service    | Path                            | Role                                               | Default port |
| ---------- | ------------------------------- | -------------------------------------------------- | ------------ |
| NestJS API | [apps/](../apps/) (`apps/src/`) | Primary REST API (OpenAPI/Swagger) + `/ws`         | 8000         |
| PostgreSQL | Docker / Supabase               | Primary data store                                 | 5432         |
| Redis      | Docker                          | Messaging rate limit + realtime fan-out (optional) | 6379         |

Database: **Prisma** (`apps/prisma/schema.prisma`, migrations in `apps/prisma/migrations/`). Local/Docker: `npm run db:migrate` or `prisma migrate deploy` in the API container entrypoint.

## Current module layout (implemented)

```
apps/src/
├── main.ts                    # Fastify, helmet, CORS, raw-body hook, /ws adapter
├── swagger.ts                 # OpenAPI document (/docs, /openapi.json)
├── app.module.ts
├── config/                    # env validation (Joi), config loader, CORS allowlist
├── prisma/                    # PrismaService
├── generated/prisma/          # Prisma client (generated)
├── supabase/                  # DB module wrapper + shared enums
├── auth/                      # ClerkAuthGuard, AdminGuard, CurrentClerkUser, raw-body helper
├── common/                    # audit log, pagination DTO, Swagger helpers
├── integrations/              # Stripe, Brevo, Clerk, R2, Supabase Storage
├── redis/                     # optional connection (REDIS_URL), in-process fallback
└── modules/
    ├── health/                # GET /health, GET /ready
    ├── users/                 # /me, /me/profile, /me/chef-profile, /me/avatar, /admin/users, /admin/clients, /admin/chefs
    ├── chef-onboarding/       # candidatures, KYC documents, referentials, daily dossier job (FLOW-01)
    ├── dishes/                # chef dishes and menus, public vitrine, moderation, recipe sheet and shopping list (FLOW-02)
    ├── catalog/               # admin meals/menu-weeks/formules (Lab's Food content)
    ├── bookings/              # /me/bookings, /chef/bookings, /admin/bookings; 72 h unpaid hold job; CGV V1 requests (`booking-requests.service.ts`)
    ├── calendar/              # working hours, agenda, blocks, free slots, .ics feed (/chef/availability, /chef/agenda, /chef/calendar-feed)
    ├── quotes/                # custom requests and offers; accepting an offer creates the booking (BLK-10)
    ├── messaging/             # conversations, attachments, /ws gateway, unread-message emails
    ├── contact/               # public contact form + admin inbox
    ├── shopping-lists/        # ingredient aggregation service
    ├── stats/                 # /me/dashboard, /me/stats, /admin/dashboard
    ├── platform-settings/     # commission setting, GET /pricing-rules
    ├── payments/              # card (Checkout, PaymentIntent), CESU, immediate advance, commission invoices, Stripe Connect, SEPA, fiscal attestations (FLOW-03)
    ├── stripe-webhooks/       # POST /webhooks/stripe (raw-body signature check)
    └── clerk-webhooks/        # POST /webhooks/clerk (Svix)
```

## Target backend modules (from specs)

Modules below are the NestJS boundaries the specs call for, with where each one stands.

| Module           | Responsibility                                        | Status / primary routes                                                          |
| ---------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| `auth`           | Clerk session bridge, role resolution                 | **Done** — Clerk + `UsersService` upsert                                          |
| `users`          | User row + **client profile** (CRM fields)            | **Done** — `GET/PATCH /me/profile`, `/admin/clients`, account deletion (`DELETE /me`, `DELETE /admin/users/:id`); GDPR export and account settings to do |
| `catalog`        | Meals, weekly menu, formules                          | **Done** — admin meals/menu-weeks/formules                                       |
| `bookings`       | Session lifecycle, reference `LF-…`, meals on booking | **Done** — creation (`pending`) and follow-up on `/me/bookings`, `/chef/bookings`, `/admin/bookings` |
| `calendar`       | Working hours, agenda, blocks, free slots, `.ics` feed | **Done** — `/chef/availability`, `/chef/agenda`, `/chef/calendar-feed`, `GET /calendar/feed/:token.ics`, `GET /me/bookings/:id/calendar-link`, `GET /calendar/booking/:token.ics`, `GET /chefs/:id/availability` |
| `shopping-lists` | Ingredient aggregation by aisle                       | **Done** — booking detail, `/chef-missions/:id/shopping-list`                    |
| `quotes`         | Sur-mesure requests & offers                          | **Done** — `POST /quotes`, `/me/quotes`, `/me/chef/quotes`, `/admin/quotes`      |
| `messaging`      | Conversations, attachments, `/ws` realtime            | **Done** — `/me/conversations`, `/admin/conversations`                           |
| `payments`       | Card, CESU, immediate advance, commissions, SAP/SEPA, tax credit | **Done** — see [payments/stripe-payments-contract.md](./payments/stripe-payments-contract.md) |
| `kossam`         | Kossam product orders                                 | To do — admin `/admin/kossam-orders`; public submit from main site               |
| `recruitment`    | Chef applications + documents                         | **Done** as `chef-onboarding` — `/chef-applications`, `/admin/chef-applications` |
| `contact`        | Site contact inbox                                    | **Done** — `POST /contact-messages`, `/admin/contact-messages`                   |
| `reviews`        | Moderation & publish                                  | To do — `/admin/reviews`                                                         |
| `notifications`  | Email/SMS/in-app + preferences                        | Partial — Brevo emails per flow; no in-app, SMS or preferences                   |
| `stats`          | Dashboard aggregations                                | **Done** — `GET /me/dashboard`, `GET /me/stats`, `GET /admin/dashboard`          |
| `admin`          | Guards, badges, settings singleton                    | Partial — `AdminGuard`, `/admin/settings/commission`; badges to do               |
| `team`           | Chefs/staff & service zones                           | Partial — `GET /admin/chefs`, chef zones (`PATCH /admin/chefs/:id/zones`); staff to do |

Spec uses `/me/reservations`; implementation keeps **`bookings`** paths, split by audience: `/me/bookings`
(client), `/chef/bookings` (batch cooker), `/admin/bookings`.

## Booking lifecycle

Stored on `bookings.status`, rules in `bookings/domain/booking-status.ts`:

```
pending → confirmed → shopping → cooking → delivered → completed
       ↘ cancelled  ↘ cancelled
```

A booking is created two ways. Accepting an offer (`POST /me/quotes/:id/offers/:offerId/accept`)
makes it `confirmed` at once, paid **after** it took place ("paid" is read from its payments).
`POST /me/bookings`, `/chef/bookings` (for a client the batch cooker knows) or `/admin/bookings`
makes it `pending`, priced on the server, checked against the batch cooker's availability (not for
admins). A `pending` booking becomes `confirmed` once its payments cover it — the Stripe webhook, a
CESU payment the batch cooker confirms (the e-CESU proof is required to declare it) or the URSSAF
answer — never by a PATCH except an admin's. Unpaid, it holds the slot 72 h: both sides are reminded
at 48 h, then it is cancelled.

**CGV V1 request (decision of 2026-11-19).** A client booking that names `paymentMethod`
(`cb`, `avance_immediate`, `cesu`) is a request: nothing is paid. The client saves a card whatever
the method (`POST /me/bookings/{id}/card`, Stripe Checkout `setup`); that sends the request to the
batch cooker, who accepts or refuses within 48 h, cut short at the start (`POST
/chef/bookings/{id}/accept|refuse`). Acceptance makes it `confirmed` and sets `concludedAt` (14-day
withdrawal, contract e-mail); refusal or expiry cancels it, nothing charged. After the session the
job `bookings-charge-after` charges the saved card off session, sends the advance to URSSAF (the card
if the link never became active), or reminds a CESU client and charges the card 48 h after the end.
A card booking made less than 48 h before the start is charged at acceptance. One attempt per
booking; a refusal is the client's to settle on the payment screen (CGV 7.5). Rules:
`bookings/domain/booking-request.rules.ts`.

The batch cooker moves it to `shopping`, `cooking` (the arrival on site, from 2 h before the start:
`arrivedAt`) and `delivered`; either side closes it `completed`. Client or batch cooker cancel only
while nothing is paid and, once confirmed, before the start; a paid booking is cancelled by an
admin and refunded by hand in Stripe (no refund flow yet).

`disputed` (the web's "En litige") is temporary, until the litiges module. Only an admin sets it,
from any status but `cancelled`, and closes it to `completed` or `cancelled`. Meanwhile:
- payment answers 409 `BOOKING_DISPUTED`
- the slot stays held
- photos can still be added
- the client's recipe sheet waits for `completed`

Clients and batch cookers report a dispute through the support thread.

A `confirmed` booking moves when one side proposes a new start with a reason (`POST /me|chef/bookings/:id/reschedule`,
`health`, `family`, `travel` or `other` with a note) and the other confirms it (`PATCH …/reschedule`). Rules in
`domain/reschedule.rules.ts` (`rescheduleCheck`, MajorD 17/12):
- **Ordinary move** (`standard`, more than 48 h before): the new start more than 48 h away and at most 30 days after the
  first date; one accepted move per side; 48 h to answer, cut short to 48 h before the start.
- **Late move** (`late`, an unforeseen event inside the 48 h, until 2 h before): the new start at least 2 h away and at
  most 14 days after the first date, 3 once the groceries are bought; one late move per prestation; 12 h to answer,
  never past 2 h before the start. The hourly expiry runs every 10 minutes.
- Unanswered, the booking keeps its time and both sides are told. One proposal is open at a time. The new start is
  free, on the hour (MajorD 17/12): the batch cooker's working hours and blocks are not read, since the other side
  accepts or not; only another prestation of the batch cooker at that time refuses it (`CHEF_ALREADY_BOOKED`), checked
  when proposed and when confirmed. Bells: `booking.reschedule_proposed[_late]`, `_accepted`, `_declined`, `_expired`.
- Accepted: the time fields change, the price and the payments stay; the list and groceries reminders run again; the
  « à manger avant » dates set by hand go; a menu already frozen stays frozen (`bookings.menu_frozen_at`); a groceries
  hold not yet spent is released and placed again at the new lock (`GroceryHoldsService.realignMoved`, via
  `grocery_runs.hold_starts_at`), bought groceries are captured as planned.
- **The team moves it as often as needed** (MajorD 17/12): `PATCH /admin/bookings/:id` with a new `startsAt`
  (and `rescheduleReason`, `rescheduleReasonNote`) on a pending or confirmed booking applies at once, with the same
  effects, closes a waiting proposal, writes an accepted row by `admin` in the history and tells both sides
  (`booking.rescheduled_by_team`). It never uses up a side's move; the window counts again from the date it set.
- **No double booking** (MajorD 17/12): besides the API's checks, the exclusion constraint
  `ex_bookings_chef_no_overlap` (btree_gist) refuses two prestations of one batch cooker over the same time in a
  `HOLDS_SLOT` status, whatever the route, the console's included. Hit in the same instant, the second write answers
  `409` (`SLOT_UNAVAILABLE` on a new booking, `CHEF_ALREADY_BOOKED` on a move or an accepted offer:
  `domain/booking-overlap.ts`).
- The console filters `GET /admin/bookings?reschedule=pending|late`, reads the history on the booking
  (`rescheduleHistory`, `rescheduleAllowance`) and the moves of a batch cooker over 12 months
  (`GET /admin/chefs/:id` → `reschedules12Months`). No automatic sanction.

## Data model direction

### Implemented (Phase 1)

```mermaid
erDiagram
    users ||--o| chef_profiles : "chef_profile"
    users ||--o{ bookings : "client"
    chef_profiles ||--o{ service_offers : "offers"
    chef_profiles ||--o{ availability_slots : "exposes"
    chef_profiles ||--o{ bookings : "fulfills"
    service_offers ||--o{ bookings : "priced_as"

    users {
      uuid id
      string clerk_user_id
      string email
      enum role
    }
    bookings {
      uuid id
      string reference
      enum status
      int price_cents
    }
```

### Spec entities

Implemented: `ClientProfile`, `Meal`, `MenuWeek`, `Formule`, `BookingMeal` (junction), `ShoppingList`, `ShoppingItem`, `Quote` (+ `QuoteOffer`), `Conversation`, `ConversationParticipant`, `Message`, `MessageAttachment`, `Payment`, `ChefApplication` (+ `ChefDocument`), `ContactMessage`.

Not modelled yet: `Notification`, `KossamOrder`, `KossamOrderItem`, `Review`, `TeamMember`, `ServiceZone`, `AdminSettings` (the commission lives in `platform_settings`).

Logical ER (names follow spec; table `bookings` retained):

```mermaid
erDiagram
    users ||--o| client_profiles : "client"
    users ||--o{ bookings : "books"
    users ||--o{ quotes : "requests"
    quotes ||--o{ quote_offers : "priced_by"
    quotes ||--o| bookings : "becomes"
    bookings ||--o{ booking_meals : "includes"
    meals ||--o{ booking_meals : "selected"
    bookings ||--o| shopping_lists : "generates"
    bookings ||--o{ payments : "paid_by"
    users ||--o{ conversation_participants : "takes part"
    conversations ||--o{ conversation_participants : "has"
    conversations ||--o{ messages : "contains"
```

`chef_profiles` can later converge with team modeling (`TeamMember`, chef assignment on `bookings`) in a later design pass.

### Payments (implemented — `20260831120000_payments_sap_sepa_foundations`, `20260905120000_payments_cesu_commission_debits`, `20261013120000_urssaf_links`)

```mermaid
erDiagram
    bookings ||--o{ payments : "attempts"
    payments ||--o| commissions : "platform_fee"
    payments ||--o| cesu_settlements : "declared_as"
    commissions }o--o| commission_invoices : "invoiced_on"
    commission_invoices ||--o{ commission_debits : "collected_by"
    chef_profiles ||--o{ commissions : "earns_on"
    chef_profiles ||--o| sap_profiles : "declares"
    chef_profiles ||--o| sepa_mandates : "mandates"

    payments {
      uuid booking_id
      enum method
      enum status
      int amount_ttc
      int tax_credit_eligible_amount
      string stripe_payment_intent_id
    }
    commissions {
      uuid payment_id
      int rate_bps
      int amount_ttc_cents
      enum collection_method
    }
```

`payments` is **1:N** on `bookings` (a failed attempt is retried, and a booking can be split between
CESU and card), and `commissions` freezes the rate and VAT in force so a later rate change cannot
rewrite history. `chef_profiles` carries three Stripe flags mirrored from `account.updated`.
`urssaf_links` holds the immediate-advance enrolment per client and batch cooker. Full rationale:
[`payments/stripe-payments-contract.md`](./payments/stripe-payments-contract.md).

## Authentication

- `ClerkAuthGuard` — Bearer JWT verified with `@clerk/backend` `verifyToken`; decode-only when `CLERK_SECRET_KEY=sk_test_placeholder` (local).
- `@CurrentClerkUser()` — exposes Clerk `sub` and email in controllers.
- `AdminGuard` — requires persisted `UserRole.ADMIN` after Clerk auth.
- Chef and client resources are protected by ownership (the caller's profile), not by role; there is no `ChefGuard`.

```mermaid
flowchart TB
  subgraph frontend [Frontend team — Next.js apps]
    UI[Sign-in / Sign-up UI]
    ClerkNext["@clerk/nextjs"]
    MW[clerkMiddleware — page guards]
    APIClient[API client → LF API]
  end

  subgraph clerk [Clerk cloud]
    FAPI[FAPI — sessions]
    Dash[Dashboard — auth methods, webhooks]
  end

  subgraph backend [Backend team — NestJS :8000]
    Guard[ClerkAuthGuard — verifyToken]
    WH["POST /webhooks/clerk"]
    Me["GET /me — upsert + role"]
    Biz[Bookings, chef onboarding, admin routes…]
  end

  subgraph db [Postgres]
    Users[(users.role, profiles…)]
  end

  UI --> ClerkNext --> FAPI
  ClerkNext -->|getToken| APIClient
  APIClient -->|Bearer JWT| Guard --> Me --> Users
  Guard --> Biz
  Dash --> WH --> Users
  MW -.->|UX redirect only| UI

```

Every route needs a Clerk bearer token unless listed as public; `/admin/*` additionally requires the persisted `admin` role. Public: `/health`, `/ready`, `POST /chef-applications`, `POST /contact-messages`, `GET /referentials/*`, `GET /menus/week`, `GET /chefs/:id`, `GET /chefs/:id/showcase`, `GET /chefs/:id/availability`, `GET /chefs/:chefProfileId/cesu-info`, `GET /calendar/feed/:token.ics` and `GET /calendar/booking/:token.ics` (the token is the secret), and the two webhooks.

`POST /webhooks/clerk` and `POST /webhooks/stripe` are public but **signature-verified** against the raw request bytes (Svix and Stripe respectively). The Fastify `preParsing` hook in `apps/src/main.ts` captures the raw body for the paths listed in `apps/src/auth/fastify-raw-body.ts` — a re-serialised JSON body would fail verification.

## Integrations

| Service       | Config                                                                                     | Status                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Stripe        | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `PAYMENTS_*`, `STRIPE_CONNECT_*_URL` | **Live** — Connect destination charges (Checkout + PaymentIntent), SEPA mandates and commission debits, `POST /webhooks/stripe` |
| Brevo         | `BREVO_API_KEY`, `BREVO_SENDER_*`, `BREVO_TPL_*`                                           | **Live** — transactional templates in [`brevo/`](../brevo/README.md); an unset template id skips that email |
| Cloudflare R2 | `R2_*`                                                                                     | Public dish, menu and profile photos (`R2StorageService`); routes answer 503 without all five vars          |
| Supabase API  | `SUPABASE_*`, `SUPABASE_KYC_BUCKET`, `SUPABASE_MESSAGING_BUCKET`, `SUPABASE_INVOICES_BUCKET` | Private storage for chef KYC documents, message attachments and client invoices                                              |
| URSSAF        | `URSSAF_GATEWAY`                                                                           | Simulated only (`disabled` by default): an admin answers in URSSAF's place                                  |

## Health checks

- `GET /health` — liveness, no backing services.
- `GET /ready` — Postgres ping (Redis is not checked).

## API surface summary

### Implemented

Swagger (`/docs`) is the complete, current list. By area:

| Area                    | Routes                                                                                                   | Auth                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------- |
| Health                  | `GET /health`, `GET /ready`                                                                              | public                  |
| Account                 | `GET /thisUser`, `GET\|DELETE /me`, `/me/profile`, `/me/chef-profile`, `/me/avatar` | public; Clerk           |
| Chef onboarding         | `/chef-applications`, `/me/chef-application`, `/me/chef-documents`, `/referentials/*`                    | public; Clerk           |
| Dishes & menus          | `/me/dishes`, `/me/menus`, `/me/showcase`, `/me/suggestions`, `/me/offers`, `/menus/week`, `/chefs/:id`  | Clerk; public           |
| Missions                | `/chef-missions/:id/*`, `GET /me/culinary-map`                                                           | Clerk                   |
| Bookings                | `/me/bookings`, `/chef/bookings` (create, change, reschedule; + photos)                                  | Clerk                   |
| Agenda                  | `/chef/availability`, `/chef/agenda` (+ `/summary`, `/blocks`), `/chef/calendar-feed`; `GET /me/bookings/:id/{calendar.ics,calendar-link}`; `GET /chefs/:id/availability`, `GET /calendar/{feed,booking}/:token.ics` | Clerk; public (feed: secret link) |
| Quotes & offers         | `POST /quotes`, `/me/quotes`, `/me/chef/quotes`, `GET /pricing-rules`                                    | Clerk                   |
| Messaging               | `/me/conversations`, `/ws`                                                                               | Clerk                   |
| Payments                | `/payments/*`, `/me/bookings/:id/payment-*`, `/me/bookings/:id/cesu-proof/upload-url`, `/me/cesu-payments/:id/proof*`, `/bookings/:id/settle`, `/me/urssaf-links`, `/me/chef/*`, `/me/chef-profile/{stripe-connect,sepa-mandate,sap}`, `/me/fiscal-attestations/:year` | Clerk |
| Contact                 | `POST /contact-messages`                                                                                 | public                  |
| Stats                   | `GET /me/dashboard`, `GET /me/stats`                                                                     | Clerk                   |
| Admin                   | everything under `/admin/*` (incl. `/admin/bookings`)                                                    | Clerk + `admin`         |
| Webhooks                | `POST /webhooks/stripe`, `POST /webhooks/clerk`                                                          | signature (public)      |

### Client / public backlog (SPEC-BACKEND)

Account/notification settings, GDPR export, in-app notifications, an admin refund flow.

### Admin backlog (SPEC-ADMIN-DASHBOARD)

`/admin/dashboard/badges`, kossam-orders, reviews, team (staff; chef zones are done), settings beyond the commission.

## Documentation map

| File                                                                                             | Role                               |
| ------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `evolution/platform-spec-alignment-evolution.md` (not in the repo, see [Guiding specs](#guiding-specs)) | Platform spec gap & backlog        |
| [auth/clerk-integration-contract.md](./auth/clerk-integration-contract.md)                       | Clerk frontend ↔ backend contract  |
| [payments/stripe-payments-contract.md](./payments/stripe-payments-contract.md)                   | Payment flow, webhooks, commission |
| [evolution/payments-stripe-cb-evolution.md](./evolution/payments-stripe-cb-evolution.md)         | Payments change register           |
| [deploy/railway.md](./deploy/railway.md)                                                         | Production deploy checklist        |
| [database-connection.md](./database-connection.md)                                               | Supabase URLs                      |
| `Revisions_followup.md` (not in the repo, see [Guiding specs](#guiding-specs))                   | Former release register; versions now come from semantic-release ([deploy/railway.md](./deploy/railway.md) §5) |
