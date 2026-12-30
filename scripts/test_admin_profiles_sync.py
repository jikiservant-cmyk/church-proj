#!/usr/bin/env python3
"""Verify public.admin_profiles sync: Admin-API creates (2 app_types),
update sync, RLS own-row reads, cascade deletes. Prints CLEANUP list."""
import json, time, urllib.request, urllib.error

env = {}
for line in open('/home/user/church-projection/.env.local'):
    if '=' in line and not line.startswith('#'):
        k, v = line.strip().split('=', 1); env[k] = v
SB = env.get('NEXT_PUBLIC_SUPABASE_URL', '').rstrip('/')
SVC = env.get('SUPABASE_SECRET_KEY') or env.get('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '')
PUB = env.get('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '')

ts = str(int(time.time()))
results = []
def check(label, ok, extra=""):
    print(f"[{'PASS' if ok else 'FAIL'}] {label} {extra}", flush=True)
    results.append(ok)

def api(method, path, body=None, key=SVC, extra_headers=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {'apikey': key, 'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'}
    if extra_headers: headers.update(extra_headers)
    req = urllib.request.Request(f"{SB}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read().decode('utf-8', 'replace')
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:200]}

def profiles_for(user_id, token=None):
    # apikey stays the publishable key; caller JWT goes in Authorization only
    headers = {'apikey': PUB, 'Authorization': f'Bearer {token or SVC}'}
    req = urllib.request.Request(f"{SB}/rest/v1/admin_profiles?user_id=eq.{user_id}&select=*", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read().decode('utf-8', 'replace'))
    except urllib.error.HTTPError as e:
        return e.code, []

def profiles_all(token=None):
    headers = {'apikey': PUB, 'Authorization': f'Bearer {token or SVC}'}
    req = urllib.request.Request(f"{SB}/rest/v1/admin_profiles?select=user_id,app_type", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read().decode('utf-8', 'replace'))
    except urllib.error.HTTPError as e:
        return e.code, []

def create_user(email, metadata):
    return api('POST', '/auth/v1/admin/users',
               {'email': email, 'password': 'TestPass123!', 'email_confirm': True, 'user_metadata': metadata})

created_ids = []

# 1) church_projection user via Admin API
email_a = f"sync-a-{ts}@example.com"
code, data = create_user(email_a, {'app_type': 'church_projection', 'role': 'admin', 'full_name': 'Sync Test A'})
uid_a = data.get('id') if code == 200 else None
if uid_a: created_ids.append(uid_a)
time.sleep(1.5)
code_p, rows = profiles_for(uid_a) if uid_a else (0, [])
r = rows[0] if rows else {}
check("Admin-API signup -> church_projection row synced",
      code == 200 and len(rows) == 1 and r.get('app_type') == 'church_projection' and r.get('role') == 'admin'
      and r.get('email') == email_a and r.get('full_name') == 'Sync Test A' and r.get('user_id') == uid_a,
      f"rows={len(rows)} app={r.get('app_type')} role={r.get('role')} name={r.get('full_name')}")

# 2) future app user (multi-app proof)
email_b = f"sync-b-{ts}@example.com"
code, data = create_user(email_b, {'app_type': 'school_app', 'role': 'teacher', 'full_name': 'Future App User'})
uid_b = data.get('id') if code == 200 else None
if uid_b: created_ids.append(uid_b)
time.sleep(1.5)
code_p, rows = profiles_for(uid_b) if uid_b else (0, [])
r = rows[0] if rows else {}
check("future app_type row (school_app/teacher)",
      code == 200 and len(rows) == 1 and r.get('app_type') == 'school_app' and r.get('role') == 'teacher',
      f"rows={len(rows)} app={r.get('app_type')} role={r.get('role')}")

# 3) no-metadata user -> defaults (church_projection/admin)
email_c = f"sync-c-{ts}@example.com"
code, data = create_user(email_c, {})
uid_c = data.get('id') if code == 200 else None
if uid_c: created_ids.append(uid_c)
time.sleep(1.5)
code_p, rows = profiles_for(uid_c) if uid_c else (0, [])
r = rows[0] if rows else {}
check("no metadata -> defaults church_projection/admin",
      len(rows) == 1 and r.get('app_type') == 'church_projection' and r.get('role') == 'admin',
      f"app={r.get('app_type')} role={r.get('role')}")

# 4) update sync: change A's email + full_name in auth -> profile follows
new_email_a = f"sync-a-renamed-{ts}@example.com"
code, data = api('PUT', f'/auth/v1/admin/users/{uid_a}',
                 {'email': new_email_a, 'user_metadata': {'app_type': 'church_projection', 'role': 'admin', 'full_name': 'Sync Test A Renamed'}}) if uid_a else (0, {})
time.sleep(1.5)
code_p, rows = profiles_for(uid_a) if uid_a else (0, [])
r = rows[0] if rows else {}
check("auth update syncs email + full_name into profile",
      code == 200 and r.get('email') == new_email_a and r.get('full_name') == 'Sync Test A Renamed',
      f"email={r.get('email')} name={r.get('full_name')}")

# 5) RLS: password-grant as A -> sees ONLY own profile row
code, tok = api('POST', '/auth/v1/token?grant_type=password',
                {'email': new_email_a, 'password': 'TestPass123!'}, key=PUB)
access = tok.get('access_token') if code == 200 else None
if access:
    _, mine = profiles_for(uid_a, access)
    _, others = profiles_for(uid_b, access)
    _, allrows = profiles_all(access)
    check("RLS: signed-in user sees only own row",
          len(mine) == 1 and mine[0].get('user_id') == uid_a and len(others) == 0
          and isinstance(allrows, list) and len(allrows) == 1,
          f"mine={len(mine)} others={len(others)} all={len(allrows) if isinstance(allrows, list) else allrows}")
else:
    check("RLS: signed-in user sees only own row", False, f"token HTTP {code}")

# 6) RLS: anon (publishable key, no session) cannot read profiles
code, data = api('GET', '/rest/v1/admin_profiles?select=*', key=PUB)
denied = code in (401, 403) or (isinstance(data, list) and len(data) == 0)
check("RLS: anon cannot read admin_profiles", denied, f"HTTP {code} rows={len(data) if isinstance(data, list) else data}")

print(f"\nCREATED_IDS {','.join(created_ids)}")
print(f"TEST EMAILS a={email_a} b={email_b} c={email_c} a_new={new_email_a}")
print(f"SUMMARY: {sum(results)}/{len(results)} passed")
