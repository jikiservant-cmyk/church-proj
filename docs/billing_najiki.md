# Billing via Na'jiki Finance — subscriptions

Church Projection collects platform subscription payments through the user's
Na'jiki Tech Payment & Messaging Gateway (`jikiservant-cmyk/najiki-finance2`).
The two systems stay in separate Supabase projects and talk only through the
partner API (Bearer application key) plus HMAC-signed webhooks — no shared
tables.

## Status

- **Subscription plumbing: built and tested** against a local mock gateway
  that implements the same contract (`scripts/mock_najiki.mjs`,
  `scripts/test_billing_flow.py` — 16/16 PASS, plus growth-plan and
  failed-payment checks PASS).
- **Live go-live still needs the real gateway coordinates** (see
  "Registration checklist"). Until then `.env.local` points at the local mock
  (`http://localhost:4555`) — test only, never launch with that.
- Pricing lives in the **`projection.billing_plans` table** (seeded Starter
  UGX 15,000/30d, Growth UGX 40,000/30d placeholders). Checkout, settlement
  and the Billing page catalogue all read the DB row server-side, so a
  price/period/blurb/active change there applies immediately with **no
  deploy**. `src/lib/billing.js` keeps matching fallback defaults only.
  Launch remains free-first until real prices are set in the table.
  Inventing a brand-new plan (e.g. `conference`) needs **no code or
  constraint change**: insert a `billing_plans` row and it appears in the
  catalogue, checkout and settlement immediately. `subscriptions.plan` and
  `billing_events.plan` carry FKs to `billing_plans(plan_id)`, so bogus
  plan ids are rejected by the database and in-use plan rows cannot be
  deleted (deactivate with `is_active=false` instead).

## Subscription enforcement (everything follows the plan row)

- `billing_plans` carries the allowances: `max_displays` (NULL = unlimited)
  and `allow_auto_listen`. The **effective plan** (`getEffectivePlan` in
  `billingServer.js`, mirrored by `projection.effective_plan_id()` in SQL)
  is the subscribed plan while the subscription is `active`/`trialing` and
  inside its paid period; otherwise it downgrades to the **Free** row
  (expired / past_due / cancelled / missing). Projection itself is never
  hard-locked — paid extras are.
- **Display limit** is enforced by a DB trigger on `projection.displays`
  (BEFORE INSERT), so it cannot be bypassed via REST or the UI. Free is
  seeded at 2 displays; Starter/Growth are unlimited.
- **AI auto-listen** (`POST /api/sunbird/transcribe`, used by pastor mic and
  worship listen) checks the effective plan's `allow_auto_listen` server-side
  after the membership check and returns 403 when excluded.

## How a payment flows

1. Owner/admin opens **Billing** (`/<church>/billing`, nav item in
   `TenantShell.jsx`) and chooses a plan + mobile-money number.
2. `POST /api/billing/checkout` (owner/admin only) creates a najiki intent:
   `applicationCode='church_projection'`, `paymentTypeCode='SUBSCRIPTION'`,
   `externalEntityId=<projection.subscriptions.id>`,
   `metadata={tenantId, tenantSlug, plan, subscriptionId}`. No najiki
   `tenantCode` is sent: `SUBSCRIPTION` is a platform-fee type in najiki, so
   money settles on platform LivePay credentials and is never credited to a
   tenant wallet.
3. A `pending` row is written to `projection.billing_events`
   (`najiki_reference` UNIQUE = the idempotency anchor).
4. Settlement arrives two ways, both funnel into
   `applyPaymentOutcome()` (`src/lib/billingServer.js`):
   - signed webhook `POST /api/billing/webhook` (HMAC verified on the raw
     body, ±5 min replay window, fail-closed without a secret), or
   - the page polling `GET /api/billing/status`, which asks najiki for the
     payment state.
5. On success the subscription is activated/extended (period stacks from the
   later of now vs current end for renewals, never shrinks); on failure it
   becomes `past_due`. Terminal events short-circuit, so webhook replays and
   poll/webhook races can never double-extend. Transient DB failures return
   503 from the webhook so najiki redelivers; the event stays `pending`.

## Database (projection schema)

- `subscriptions.najiki_tenant_code`, `subscriptions.last_payment_reference`
  (migration `projection_billing_najiki`).
- `projection.billing_events` — one row per payment attempt; RLS lets
  owner/admin SELECT their tenant's rows, writes are service-role only.
- Check constraints widened (migration
  `projection_billing_provider_plan_checks`): provider now allows `najiki`,
  plan now allows `growth` alongside the original values. (This mattered: the
  original constraints silently rejected those updates.)

## Registration checklist (in najiki, once)

1. Register/select the partner **Application** with code
   `church_projection`.
2. Set its `baseUrl` to Church Projection's public origin and
   `webhookPath` to `/api/billing/webhook`.
3. Set the application's outbound webhook signing secret; copy it plus the
   application API key into Church Projection's server env:
   - `NAJIKI_BASE_URL` = deployed najiki origin (no trailing slash)
   - `NAJIKI_API_KEY` = application API key
   - `NAJIKI_WEBHOOK_SECRET` = the signing secret from step 3
4. Confirm the `SUBSCRIPTION` payment type exists and platform LivePay
   credentials are active (platform-fee mode needs no per-church credentials).
5. Restart Church Projection, then run a small real checkout and confirm:
   intent created → webhook accepted → subscription `starter`/`active` with
   a period end ~30 days out.

## Owner/admin guard

Billing pages/routes require `owner`/`admin` tenant membership (operators and
viewers can open the page read-only; checkout/status/overview APIs 403 for
non-admins and 401 when signed out). The webhook has no session — its HMAC
signature is the authentication.

## Phase 2 (later): church collections

Tithes/offerings will reuse these rails with per-church najiki tenants and
each church's own LivePay credentials (`tenantCode` set, non-platform-fee
type), so settled money lands in the church's wallet instead of the platform.
