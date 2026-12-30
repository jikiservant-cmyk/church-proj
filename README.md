# Church Projection (Next.js, multi-tenant)

A production-shaped, **multi-tenant SaaS** web app that projects Luganda scripture and worship
lyrics automatically:

- 🎤 **Pastor mode** — live mic → [Sunbird AI](https://sunbird.ai) Luganda transcription
  (server-side API route) → English translation → fuzzy verse matching (incl. spoken references
  like “Yokana 3:16”) → projected Luganda + English side-by-side.
- 🎶 **Worship mode** — per-church song library + setlists, lyrics projected line-by-line, with a
  **worship auto-listen engine**: mic → Sunbird Luganda STT → lyric matching against your library
  (locked-to-song or whole-library auto-detect, setlist-aware) → the sung line projects itself.
  Manual Prev/Next remains as instant override; a timer is the dumb fallback. See
  [`docs/song_engine.md`](docs/song_engine.md).
- ⛪ **Multi-tenant** — every church is a tenant with its own slug (`/your-church/...`), team
  roles (owner/admin/operator/pastor/viewer), invitations, displays/projectors, services and
  subscription. Data isolation is enforced by Postgres Row-Level Security in the `projection`
  schema — not just by app filters.

> The old single-church Vite prototype lives in `../church-projection-legacy-vite` (kept for
> reference; it uses the legacy `public` tables).

## Stack
- **Next.js 15 (App Router)** + React 19 — server components, route handlers, middleware
- **Supabase** — Auth (cookie sessions via `@supabase/ssr`), Postgres `projection` schema (16
  tables, RLS), Realtime for the live Display screen
- **Sunbird AI** — STT + Luganda↔English translation, called only from Next.js API routes
  (`/api/sunbird/*`) so the token never reaches the browser

## Routes
| Route | What |
|---|---|
| `/` | Landing, your churches, sample global verses |
| `/signup`, `/login` | Email/password auth (Supabase Auth) |
| `/onboarding` | Create a church → you become owner (tenant, subscription, default display, idle screen — provisioned server-side) |
| `/app` | Redirect/chooser across your churches |
| `/join/[token]` | Accept a team invitation |
| `/[tenant]` | Church dashboard: stats, on-screen state, services, activity log |
| `/[tenant]/control` | Operator console: live pastor listening, translation, verse matching, announcements, blank/idle |
| `/[tenant]/display` | Projector screen (full-screen, realtime) |
| `/[tenant]/songs` | Song library, setlists, lyric projection |
| `/[tenant]/settings` | Church profile, displays, team & roles, invitations, subscription |

## Run locally
```bash
cd church-projection
npm install
# .env.local is already configured for the Supabase project.
# Paste your Sunbird token (https://api.sunbird.ai → API keys):
#   SUNBIRD_API_TOKEN=...
npm run dev        # http://localhost:3000
```

Then: **Sign up → Create your church → Open Control → Open Display** (drag the Display window to
the projector / extended screen and hit ⛶ Fullscreen).

## Environment (`.env.local`)
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — browser-safe (RLS protects data)
- `SUPABASE_SECRET_KEY` — **server only** service-role key, used by `/api/tenants` and
  `/api/invitations/accept` for provisioning. Never import the admin client in client code.
- `SUNBIRD_API_TOKEN` — **server only**, used by `/api/sunbird/*`.

## Multi-tenancy & security model
- Tenant resolution: slug in the path (`/[tenant]/...`), membership checked in the tenant layout
  on the server. The Display route renders without the app shell.
- Every domain table has `tenant_id`; RLS policies (`is_tenant_member`, `has_tenant_role`)
  restrict rows by membership + role. Viewers are read-only (incl. the Display screen);
  operators/pastors project; only owners/admins manage team, displays and church settings.
- `bible_verses.tenant_id IS NULL` rows are the shared global library every church can read.
- `projection_states` = one live screen per tenant **per display** (Realtime-enabled, versioned).
- `projection_history` is an append-only audit log (no update/delete policies for users).
- Schema reference: [`supabase/projection_schema.md`](supabase/projection_schema.md).

## Project structure
```
src/
  middleware.js            session refresh + x-pathname header
  lib/supabase/            browser / server-cookie / admin clients (schema = projection)
  lib/audio.js, wav.js     mic capture → chunked WAV
  lib/verseMatch.js        reference parsing + fuzzy verse matching
  lib/songMatch.js         worship lyric matching (locked + auto-detect tracker)
  lib/projection.js        save live screen state + audit logging
  components/              TenantShell, ControlPanel, DisplayScreen, SongsPanel,
                           ServicesPanel, SettingsPanel, auth/onboarding/join forms
  app/
    [tenantSlug]/          dashboard, control, display, songs, settings
    api/tenants            church provisioning (service role)
    api/invitations/accept team joining (service role)
    api/sunbird/*          transcribe + translate (token server-side)
```

## Still on the roadmap
- Subdomain tenancy (`grace.myapp.com`) once deployed on a real domain
- ✅ Worship auto-listen engine (STT lyric-matching, locked + auto-detect modes) — see `docs/song_engine.md`. Optional Phase 2: Shazam-style audio fingerprinting as a complement for backing tracks
- Platform-global worship song library so new churches don't start empty (mirrors the global `bible_verses` library)
- ✅ Full Bible versions loaded into `projection.bible_texts` (Luganda OLCB — CC BY-SA, Biblica/eBible; English WEB/KJV/ASV — public domain via Bolls.life whole-translation downloads). Rerun anytime with `python3 scripts/load_bible_versions.py`. Next: a version picker in the Control console.
- Billing webhooks (Stripe/Mobile Money) writing to `subscriptions`
- Turn Supabase **email confirmation back ON** before public launch (currently autoconfirm is
  enabled on this project so signup works instantly during testing) and set the production
  Site URL / redirect allow-list in Supabase Auth settings.

## Honest limitations
- Sunbird STT is chunked (~8s clips), not a true stream — small latency.
- Sung lyrics are followed via Sunbird STT lyric-matching (needs the token + a well-placed mic); sung Luganda over a full band is harder for STT than speech, so occasional held lines happen — manual Prev/Next always overrides instantly, and the 4s timer remains as fallback.
- Luganda→English translation is good, not perfect — operators confirm the projected verse.
