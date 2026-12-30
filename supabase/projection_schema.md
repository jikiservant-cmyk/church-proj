# `projection` schema — multi-tenant church projection platform

Applied to Supabase project `fnafgocktyfhdzwvtcrc` via migrations:

| Version | Migration |
|---|---|
| 20261229082002 | `projection_multitenant_core` |
| 20261229082008 | `projection_domain_tables` |
| 20261229082014 | `projection_live_state_tables` |
| 20261229082025 | `projection_rls_policies` |
| 20261229082029 | `projection_seed_default_tenant` |
| 20261229083019 | `projection_bible_versions_library` |

The schema is exposed through PostgREST (`public, storage, graphql_public, projection`), so the
app accesses it with `supabase.schema('projection')`.

## Design principles
- **Tenant = one church.** Every tenant-owned row carries `tenant_id` (UUID FK → `tenants`, cascade delete).
- **Global library exception:** `bible_verses.tenant_id IS NULL` means a platform-shared verse that
  every church can read. Tenant rows are that church's own/custom verses.
- **UUID primary keys** everywhere; `created_at` / `updated_at` timestamps (auto-maintained by trigger).
- **RLS enabled on all 16 tables.** Isolation helpers are `SECURITY DEFINER` functions:
  `is_tenant_member(tenant_id)`, `has_tenant_role(tenant_id, roles[])`, `get_tenant_role(tenant_id)`.
- Defense in depth for the Next.js app: resolve the tenant server-side, filter every query by
  `tenant_id`, *and* rely on RLS — a wrong/missing filter still can't leak another church's data.

## Roles (per tenant, stored in `tenant_members`)
| Role | Can do |
|---|---|
| `owner` | Everything incl. delete church, manage members/billing view |
| `admin` | Manage members/invites, content CRUD, delete content |
| `operator` | Projectionist: project verses/lyrics, manage songs/services/displays |
| `pastor` | Create/edit content, project; cannot delete content |
| `viewer` | Read-only (incl. the Display/projector screen via Realtime) |

Subscriptions are writable **only by the server-side service role** (billing webhooks run server-side
in Next.js API routes). `projection_history` is append-only for authenticated users (no update/delete
policies) so the audit log can't be tampered with from the browser.

## Tables

### Platform / identity
- **tenants** — `name`, unique `slug` (used for subdomain/path routing), `logo_url`, `timezone`
  (default `Africa/Kampala`), `default_language`/`secondary_language` (lug/eng/sw/run/nyn/ach/teo/lgg),
  `settings` jsonb, `is_active`.
- **profiles** — `id` FK → `auth.users`, email, full_name, avatar_url.
- **tenant_members** — PK `(tenant_id, user_id)`, `role`, `invited_by`, `joined_at`.
- **invitations** — email, role, random `token`, 7-day expiry, one pending invite per email per tenant.
- **subscriptions** — one per tenant; `plan` (free/starter/pro/enterprise), `status`
  (trialing/active/past_due/cancelled/incomplete), provider (manual/stripe/paypal/mobile_money),
  period dates.

### Church domain
- **bible_verses** — book/chapter/verse(+verse_end), reference, `luganda`, `english`, source.
  Unique global and per-tenant verse indexes; GIN full-text indexes on both languages for matching.
- **songs** — title, author, language, `lyrics` (line-per-slide), `lyrics_english`, tags[].
- **setlists** + **setlist_items** — ordered worship sets per service date (`tenant_id` denormalized
  onto items for clean RLS); unique song per setlist.
- **services** — title, service_type, scheduled_at, status (scheduled/live/ended/cancelled).
- **displays** — screens/projectors per church; at most one `is_default` per tenant; `last_seen_at`.
- **announcements** — slide title/body/media_url, sort_order, is_active.
- **media_assets** — storage_path and/or file_url (checked), mime/file type, size, uploaded_by.
- **transcripts** — pastor speech log per service: luganda_text, english_text, matched verse/song.

### Live projection
- **projection_states** — the current screen per tenant *per display* (or one default state when
  `display_id` is null). `mode` ∈ idle/scripture/lyrics/announcement/blank/countdown/media,
  `payload` jsonb, `version` auto-incremented by trigger, service/display links. Added to the
  `supabase_realtime` publication (as is `services` for live status).
- **projection_history** — audit log: who projected what, when (action, entity, payload).

## Bible versions library (platform-global, loaded 2026-12-29)

Three platform tables (server-loaded only; app users get SELECT-only RLS, incl. anon for public texts):

- **bible_translations** — version catalogue: `code`, name, language, publisher, source URL, licence +
  attribution text, one `is_default` per language. Nobody loads licence-restricted modern translations
  (NIV/ESV/NLT etc.) without the rightsholder's permission.
- **bible_books** — the 66-book Protestant canon: id 1–66, code (GEN…REV), `name_en`, `name_lug`
  (from the Luganda text itself, e.g. Olubereberye, Yokaana), testament, chapter count.
- **bible_texts** — one row per verse per translation: `book_id`, chapter, verse, `reference`
  (John 3:16), `reference_lug` (Yokaana 3:16), `text`; unique per (translation, book, chapter, verse),
  GIN full-text index on text.

Loaded versions (66 books each, apocrypha excluded):

| Code | Version | Language | Licence | Verses |
|---|---|---|---|---|
| `lug-olcb` (default lug) | Bayibuli Entukuvu / Open Luganda Contemporary Bible — Biblica © 1984–2014 | Luganda | CC BY-SA 4.0 via eBible.org | 31,104 |
| `eng-web` (default eng) | World English Bible | English | Public domain | 31,098 |
| `eng-kjv` | King James Version | English | Public domain | 31,112 |
| `eng-asv` | American Standard Version (1901) | English | Public domain | 31,085 |

Loader: `scripts/load_bible_versions.py` (stdlib only; downloads whole-translation files from
eBible/Biblica via the apravint/bible-texts GitHub release and from Bolls.life static JSON,
strips Strong's `<S>` tags from KJV/ASV, upserts in batches — safe to re-run). The app's paired
`bible_verses` table (global seed + per-tenant customs) still drives projection matching today;
a version picker on top of `bible_texts` is the next UI step.

## Seed data (starter tenant)
- Tenant `default-church` ("Default Church", Africa/Kampala, Luganda+English) + free/active subscription.
- 5 starter verses copied as the **global** library; 3 starter songs assigned to `default-church`.
- One default display ("Main Projector") + its idle `projection_states` row.
- No users/members seeded yet — `profiles.id` references `auth.users`, so the first Next.js signup
  flow creates profile + owner membership server-side (service role).

## Access notes
- **anon:** can read *only* global (`tenant_id IS NULL`) verses. Everything else is denied —
  verified live: verses `200`, tenants `401 permission denied`.
- **authenticated:** only through RLS membership/role policies above.
- **service_role (Next.js server only):** bypasses RLS — used for tenant-by-slug resolution,
  signup provisioning, invitations acceptance, and billing webhooks. Never expose it to the browser.

## Status
The legacy single-church tables in `public` (`bible_verses`, `songs`, `projection_state`) are untouched
and still power the current Vite prototype. Cut over to `projection.*` when the Next.js multi-tenant
app is built; then the `public` tables can be dropped.
