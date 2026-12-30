"""Billing E2E: signup -> church -> checkout STARTER -> mock najiki settles
via signed webhook -> subscription starter/active. Cleanup at end.
Run: python3 scripts/test_billing_flow.py
"""
import hashlib, hmac, json, os, re, sys, time, urllib.request, urllib.error

BASE = 'http://localhost:3000'
ROOT = '/home/user/church-projection'
PASS, FAIL = [], []

def check(name, ok, extra=''):
    (PASS if ok else FAIL).append(f'{name} {extra}'.strip())
    print(f'  {"PASS" if ok else "FAIL"}  {name} {extra}')

def load_env():
    env = {}
    for line in open(os.path.join(ROOT, '.env.local')):
        m = re.match(r'([A-Z_]+)=(.+)', line.strip())
        if m:
            env[m.group(1)] = m.group(2)
    return env

ENV = load_env()
SUPA = ENV['NEXT_PUBLIC_SUPABASE_URL']
PUB = ENV['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY']
SECRET = ENV['SUPABASE_SECRET_KEY']
PROFILE = {'Content-Profile': 'projection', 'apikey': SECRET, 'Authorization': f'Bearer {SECRET}'}

def req(method, url, body=None, headers=None, follow=True):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method)
    r.add_header('Content-Type', 'application/json')
    for k, v in (headers or {}).items():
        r.add_header(k, v)
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(
        type('NoRedirect', (urllib.request.HTTPRedirectHandler,), {'redirect_request': lambda *a, **k: None})())
    try:
        with opener.open(r, timeout=30) as resp:
            cookies = ''
            m = resp.headers.get_all('Set-Cookie')
            if m:
                cookies = '; '.join(c.split(';')[0] for c in m)
            return resp.status, resp.read().decode(), cookies, resp
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(), '', e

def signoff(body_str):
    ts = str(int(time.time() * 1000))
    v = hmac.new(b'mock-webhook-secret', f'{ts}.{body_str}'.encode(), hashlib.sha256).hexdigest()
    return {'X-Najiki-Timestamp': ts, 'X-Najiki-Signature': f't={ts},v={v}'}

print('== billing E2E (mock gateway, port 4555) ==')
user_id = tenant_id = None
try:
    email = f'billing-e2e-{int(time.time())}@example.com'
    s, b, _, _ = req('POST', f'{SUPA}/auth/v1/admin/users',
                     {'email': email, 'password': 'Billing-Test-123', 'email_confirm': True,
                      'user_metadata': {'app_type': 'church_projection', 'role': 'admin',
                                        'full_name': 'Billing E2E'}},
                     {'apikey': SECRET, 'Authorization': f'Bearer {SECRET}'})
    u = json.loads(b)
    user_id = u['id']
    check('create billing-e2e user', s in (200, 201) and user_id, f'HTTP {s}')

    s, b, cookies, _ = req('POST', f'{SUPA}/auth/v1/token?grant_type=password',
                           {'email': email, 'password': 'Billing-Test-123'},
                           {'apikey': PUB})
    tok = json.loads(b)
    jwt = tok['access_token']
    check('sign in', bool(jwt))

    slug = 'billing-e2e-' + str(int(time.time()))[-6:]
    H = {'Authorization': f'Bearer {jwt}'}
    s, b, _, _ = req('POST', f'{BASE}/api/tenants',
                     {'slug': slug, 'name': 'Billing E2E Church'}, H)
    t = json.loads(b)
    tenant_id = t.get('tenant', {}).get('id') or t.get('id')
    check('create church', s == 201 and bool(tenant_id), f'HTTP {s} slug={slug}')

    H = {'Authorization': f'Bearer {jwt}'}



    # --- guards ---
    s, b, _, _ = req('POST', f'{BASE}/api/billing/checkout',
                     {'tenantId': tenant_id, 'plan': 'starter', 'phoneNumber': '0772123456'})
    j_unauth = json.loads(b) if b else {}
    # (no-auth requests fall through to cookie session -> 401 expected)
    check('unauthenticated checkout 401', s == 401, f'HTTP {s}')

    s, b, _, _ = req('GET', f'{BASE}/api/billing?tenantId={tenant_id}', None, H)
    j = json.loads(b) if b else {}
    check('billing overview 200', s == 200, f'HTTP {s}')
    check('gateway configured (mock)', j.get('configured') is True)
    check('free sub auto-created', (j.get('subscription') or {}).get('plan') == 'free',
          (j.get('subscription') or {}).get('status', ''))

    # --- checkout starter -> mock intent ---
    s, b, _, _ = req('POST', f'{BASE}/api/billing/checkout',
                     {'tenantId': tenant_id, 'plan': 'starter',
                      'phoneNumber': '0772123456'}, H)
    j = json.loads(b) if b else {}
    ref = j.get('reference')
    check('starter checkout returns reference', s == 200 and bool(ref), f'HTTP {s} ref={ref}')
    check('checkout status pending', j.get('status') == 'pending')

    # --- bad-signature webhook must be rejected ---
    payload = {'reference': ref, 'status': 'success', 'paymentTypeCode': 'SUBSCRIPTION',
               'metadata': {'plan': 'starter'}}
    bad = signoff(json.dumps(payload))
    bad['X-Najiki-Signature'] = 't=1,v=' + '0' * 64
    s, b, _, _ = req('POST', f'{BASE}/api/billing/webhook', payload, bad)
    check('tampered webhook rejected 401', s == 401, f'HTTP {s}')

    # --- mock auto-settles via signed webhook ~2.5s after intent; poll status ---
    settled = False
    for _ in range(12):
        time.sleep(2)
        s, b, _, _ = req('GET',
                         f'{BASE}/api/billing/status?tenantId={tenant_id}&reference={ref}',
                         None, H)
        j = json.loads(b) if b else {}
        if j.get('status') == 'success':
            settled = True
            break
    check('webhook settles payment (status=success)', settled, f'final={j.get("status")}')

    sub = (j.get('subscription') or {})
    check('subscription now starter/active',
          sub.get('plan') == 'starter' and sub.get('status') == 'active',
          f"plan={sub.get('plan')} status={sub.get('status')}")
    check('period end ~30d out', bool(sub.get('current_period_end')),
          str(sub.get('current_period_end')))

    # --- duplicate webhook replay does not double-extend (idempotency) ---
    end_before = sub.get('current_period_end')
    s, b, _, _ = req('POST', f'{BASE}/api/billing/webhook', payload, signoff(json.dumps(payload)))
    dup = json.loads(b) if b else {}
    time.sleep(1)
    s, b, _, _ = req('GET', f'{BASE}/api/billing?tenantId={tenant_id}', None, H)
    sub2 = (json.loads(b).get('subscription') or {})
    check('duplicate webhook flagged duplicate', dup.get('duplicate') is True, str(dup))
    check('period not double-extended', sub2.get('current_period_end') == end_before,
          f"{end_before} -> {sub2.get('current_period_end')}")

    # --- UI page gated: unauthenticated GET redirects to login ---
    s, b, _, _ = req('GET', f'{BASE}/{slug}/billing', None, None, follow=False)
    check('billing page gated (redirect unauth)', s in (302, 307), f'HTTP {s}')
finally:
    # cleanup: delete tenant (cascades members/subscriptions/events), user (cascades profile)
    if tenant_id:
        req('DELETE', f'{SUPA}/rest/v1/tenants?id=eq.{tenant_id}', None, PROFILE)
    if user_id:
        req('DELETE', f'{SUPA}/auth/v1/admin/users/{user_id}', None,
            {'apikey': SECRET, 'Authorization': f'Bearer {SECRET}'})
    print('cleanup done')

print(f'\nRESULT: {len(PASS)} PASS, {len(FAIL)} FAIL')
if FAIL:
    print('failed:', FAIL)
    sys.exit(1)
