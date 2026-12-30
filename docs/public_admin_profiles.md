# `public.admin_profiles` — multi-app identity sync

One Supabase project (`fnafgocktyfhdzwvtcrc`) will host **multiple applications**.
`public.admin_profiles` is the shared identity layer: it records, for every
person (`auth.users` row) and every application they belong to, **which app
they joined and their role in it**.

## How sync works (no app code needed)

Triggers on `auth.users`:

- `on_auth_user_created` — `AFTER INSERT` → `handle_auth_user_sync()` inserts a
  profile row from `NEW.raw_user_meta_data`:
  - `app_type` ← `user_metadata.app_type` (default `church_projection`)
  - `role` ← `user_metadata.role` (default `admin` for church_projection, else `member`)
  - `email`, `full_name`, `display_name`, `avatar_url`, `phone` copied across
- `on_auth_user_updated` — `AFTER UPDATE OF email, raw_user_meta_data` → keeps
  email/name/avatar/phone in sync on all of the person's profile rows
- Deleting the auth user cascades (`user_id … ON DELETE CASCADE`)
- `trg_admin_profiles_updated_at` maintains `updated_at`

Backfill in the migration created rows for any pre-existing auth users.

## Plugging in a NEW application (3 steps)

1. On signup, pass metadata: `supabase.auth.signUp({ email, password, options: { data: { app_type: 'my_new_app', role: 'member', full_name } } })`
   → the trigger creates their row automatically. Nothing else to write.
2. Read the current user's rows (RLS allows own rows only):
   `supabase.from('admin_profiles').select('*').eq('app_type', 'my_new_app')`
3. Admin operations (list members of an app, change roles/status) use the
   **service-role key** server-side — it bypasses RLS.

A person can belong to several apps: one row per `(user_id, app_type)`
(unique constraint), so joining app #2 never disturbs app #1.

## Columns

| Column | Purpose |
|---|---|
| `id` | surrogate PK |
| `user_id` | → `auth.users.id` (the person's id), cascade delete |
| `app_type` | application key, snake_case, e.g. `church_projection` |
| `role` | free text (`admin`, `member`, `teacher`, …) — deliberately unconstrained so new apps never need a migration |
| `email`, `full_name`, `display_name`, `avatar_url`, `phone` | identity fields synced from auth metadata |
| `status` | `active` / `invited` / `suspended` … (free text) |
| `invited_by` | who invited them (→ auth.users) |
| `metadata` jsonb | app-specific extensible data — prefer this over new columns |
| `preferences` jsonb | per-app user preferences |
| `created_at`, `updated_at` | timestamps (updated_at trigger-maintained) |

## Security (RLS)

- RLS enabled. `authenticated` users can **SELECT only their own rows**
  (`user_id = auth.uid()`); no INSERT/UPDATE/DELETE grants for them
  (role escalation via API is impossible — writes go through triggers/service role).
- `anon` gets zero rows. `service_role` has full access (server-side admin ops).

## Relationship to the church app's own tables

- `admin_profiles` (public) = **identity + which app + app-level role**
- `projection.tenant_members` (projection schema) = **which church (tenant) +
  role inside that church** (owner/operator/viewer) — unchanged, still the
  app's authorization source for tenant data
- `projection.profiles` = legacy per-app profile table still written by the
  current login/signup code; `admin_profiles` supersedes it as the identity
  record going forward

## Tests

`scripts/test_admin_profiles_sync.py` — creates users in 3 app configurations,
verifies sync + update propagation + RLS own-row isolation + anon denial.
Verified 6/6 on 2026-12-29, plus a real UI signup through the patched
`SignupForm` (stamps `app_type: 'church_projection', role: 'admin'`).
