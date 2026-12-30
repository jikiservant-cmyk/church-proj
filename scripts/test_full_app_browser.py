"""Full-app functional browser test (Playwright).

Walks the entire product end-to-end in a real browser: landing, UI signup +
email confirmation, login, church onboarding, dashboard + services, control
console -> display projection (reference, chapter/verse picker, manual
search, announcement, themes, blank/idle), songs (add/search/library,
background picker, projection stepping, auto-advance, setlists, delete),
settings (profile save, displays CRUD, role change, invitations), join flows
(wrong-email denial, operator + viewer acceptance, token reuse), role
permission surfaces, billing checkout (Starter -> Growth via mock Na'jiki),
Sunbird translate/transcribe APIs, the fake-microphone Auto (Luganda +
English) pastor-audio loop, second-church creation + switcher, and logout.

All data is throwaway (fulltest-*) and deleted at the end. App must be
running on http://localhost:3000 (production build) and the mock Na'jiki
gateway on :4555. Run:  python3 scripts/test_full_app_browser.py
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from playwright.sync_api import sync_playwright

ROOT = '/home/user/church-projection'
BASE = 'http://localhost:3000'
PASS, FAIL, INFO = [], [], []


def record(kind, name, detail=''):
    (PASS if kind == 'PASS' else FAIL if kind == 'FAIL' else INFO).append((name, detail))
    print(f"  {kind:4s} {name} {detail}".rstrip(), flush=True)


def check(name, cond, detail=''):
    record('PASS' if cond else 'FAIL', name, detail)


def info(name, detail=''):
    record('INFO', name, detail)


def load_env():
    env = {}
    for line in open(os.path.join(ROOT, '.env.local')):
        m = re.match(r'([A-Z_]+)=(.+)', line.strip())
        if m:
            env[m.group(1)] = m.group(2)
    return env


ENV = load_env()
SUPA, PUB, SECRET = (ENV['NEXT_PUBLIC_SUPABASE_URL'],
                     ENV['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'], ENV['SUPABASE_SECRET_KEY'])
TS = str(int(time.time()))
users, to_delete_users, to_delete_tenants = {}, [], []
PAGE_ERRORS = []


def req(method, url, body=None, headers=None, raw=False):
    data = body if raw else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if body is not None and not raw:
        r.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(r, timeout=60) as x:
            return x.status, x.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def J(t):
    try:
        return json.loads(t)
    except Exception:
        return {}


def admin_headers():
    return {'apikey': SECRET, 'Authorization': f'Bearer {SECRET}'}


def create_user_admin(label):
    """Pre-confirmed user for operator/viewer/outsider seats (Admin API)."""
    email = f'fulltest-{TS}-{label}@example.com'
    pw = f'Fulltest-{TS}-{label}-Passw0rd!'
    s, b = req('POST', f'{SUPA}/auth/v1/admin/users',
               {'email': email, 'password': pw, 'email_confirm': True,
                'user_metadata': {'app_type': 'church_projection', 'role': 'admin',
                                  'full_name': f'Fulltest {label}'}},
               admin_headers())
    uid = J(b).get('id')
    if not uid:
        raise RuntimeError(f'create_user {label} HTTP {s}: {b[:200]}')
    to_delete_users.append(uid)
    s, b = req('POST', f'{SUPA}/auth/v1/token?grant_type=password',
               {'email': email, 'password': pw}, {'apikey': PUB})
    users[label] = {'id': uid, 'email': email, 'password': pw,
                    'jwt': J(b).get('access_token', '')}
    return users[label]


def find_user_id(email):
    for page_no in range(1, 6):
        s, b = req('GET', f'{SUPA}/auth/v1/admin/users?per_page=200&page={page_no}',
                   None, admin_headers())
        found = [u for u in J(b).get('users', []) if u.get('email') == email]
        if found:
            return found[0]['id']
        if len(J(b).get('users', [])) < 200:
            break
    return None


def rest_get(path, jwt, extra=None):
    h = {'apikey': PUB, 'Authorization': f'Bearer {jwt}', 'Accept-Profile': 'projection'}
    if extra:
        h.update(extra)
    return req('GET', f'{SUPA}/rest/v1/{path}', None, h)


def body_text(page):
    try:
        return page.inner_text('body', timeout=8000)
    except Exception:
        return ''


def wait_text(page, needle, timeout=25, present=True, label=''):
    deadline = time.time() + timeout
    hit = False
    while time.time() < deadline:
        hit = needle.lower() in body_text(page).lower()
        if hit == present:
            return True
        page.wait_for_timeout(400)
    record('FAIL' if present else 'PASS', f'wait_text {label or needle!r}',
           f'{"still missing" if present else "still present"} after {timeout}s')
    return False


def wait_url(page, needle, timeout=25):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if needle in page.url:
            return True
        page.wait_for_timeout(300)
    return False


def shot(page, name):
    path = os.path.join(ROOT, 'screenshots', f'fulltest_{name}.png')
    try:
        page.screenshot(path=path)
        info(f'screenshot {name}', path)
    except Exception as e:
        info(f'screenshot {name} failed', str(e)[:120])


def wire_page(page, tag):
    page.set_default_timeout(15000)
    page.on('dialog', lambda d: d.accept())
    page.on('pageerror', lambda e: PAGE_ERRORS.append(f'{tag}: {e}'))


def login_ui(page, email, pw, next_path='/app'):
    for _attempt in range(3):
        try:
            page.goto(f'{BASE}/login?next={urllib.parse.quote(next_path, safe="")}',
                      wait_until='domcontentloaded', timeout=60000)
            if '/login' not in page.url:
                return True
            page.wait_for_selector('input[type="email"]', timeout=30000)
            page.wait_for_timeout(800)  # let React hydrate controlled inputs
            page.fill('input[type="email"]', email)
            page.fill('input[type="password"]', pw)
            page.click('button[type="submit"]')
            deadline = time.time() + 40
            while time.time() < deadline:
                if '/login' not in page.url:
                    return True
                page.wait_for_timeout(400)
        except Exception:
            page.wait_for_timeout(1200)
    return '/login' not in page.url


def find_button(scope, pred, timeout=20):
    """First button (in scope) whose visible text satisfies pred(text)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        btns = scope.get_by_role('button').all()
        for b in btns:
            try:
                t = b.inner_text(timeout=1500).strip()
            except Exception:
                continue
            if pred(t):
                return b, t
        time.sleep(0.4)
    return None, ''


def select_with_option(page, option_label):
    for sel in page.locator('select').all():
        try:
            opts = sel.locator('option').all_inner_texts()
        except Exception:
            continue
        if option_label in opts:
            sel.select_option(label=option_label)
            return True
    return False


def multipart_post(url, fields, file_field, file_path, jwt):
    boundary = '----fulltest' + uuid.uuid4().hex
    chunks = []
    for k, v in fields.items():
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    with open(file_path, 'rb') as f:
        data = f.read()
    chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; '
                  f'filename="chunk.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + data + b'\r\n')
    chunks.append(f'--{boundary}--\r\n'.encode())
    body = b''.join(chunks)
    return req('POST', url, body,
               {'apikey': PUB, 'Authorization': f'Bearer {jwt}',
                'Content-Type': f'multipart/form-data; boundary={boundary}'}, raw=True)


def cleanup():
    for tid in to_delete_tenants:
        req('DELETE', f'{SUPA}/rest/v1/tenants?id=eq.{tid}', None,
            {**admin_headers(), 'Content-Profile': 'projection'})
    for uid in to_delete_users:
        req('DELETE', f'{SUPA}/auth/v1/admin/users/{uid}', None, admin_headers())
    print('cleanup done', flush=True)


def main():
    print('== full-app functional test ==', flush=True)
    slugA = slugB = tidA = tidB = None
    op_link = viewer_link = None
    owner_email = f'fulltest-{TS}-owner@example.com'
    owner_pw = f'Fulltest-{TS}-Owner-Passw0rd!'
    churchA = f'Fulltest Church {TS}'
    churchB = f'Fulltest Second {TS}'

    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        # ---------- setup: operator / viewer / outsider seats ----------
        try:
            create_user_admin('operator')
            create_user_admin('viewer')
            create_user_admin('outsider')
            check('setup: seats created via Admin API', True)
        except Exception as e:
            check('setup: seats created via Admin API', False, str(e)[:200])

        owner_ctx = browser.new_context()
        owner = owner_ctx.new_page(); wire_page(owner, 'owner')

        # ---------- 1. root (logged out) -> login page (no landing) ----------
        try:
            owner.goto(BASE + '/', wait_until='domcontentloaded', timeout=30000)
            ok = wait_url(owner, '/login', 15)
            t = body_text(owner)
            check('root: logged-out visit lands on login page (minimal copy)', ok and 'Sign in' in t and 'pick up right where the last service left off' not in t, owner.url)
            check('root: landing page is gone (no hero)', 'projected automatically' not in t)
            shot(owner, 'landing')
        except Exception as e:
            check('root redirect section', False, str(e)[:200])

        # ---------- 2. UI signup: weak rejected, strong accepted ----------
        try:
            owner.goto(BASE + '/signup', wait_until='domcontentloaded', timeout=30000)
            owner.fill('input[placeholder="e.g. Grace Nakato"]', 'Fulltest Owner')
            owner.fill('input[type="email"]', owner_email)
            pws = owner.locator('input[type="password"]')
            pws.nth(0).fill('123456')
            pws.nth(1).fill('123456')
            owner.click('button[type="submit"]')
            ok = wait_text(owner, 'at least 12', timeout=8)
            check('signup UI: weak password rejected with policy message', ok)
            pws.nth(0).fill(owner_pw)
            pws.nth(1).fill(owner_pw)
            owner.click('button[type="submit"]')
            ok = wait_url(owner, '/onboarding', 30)
            check('signup UI: strong password signs in immediately (no email step)', ok,
                  owner.url)
        except Exception as e:
            check('signup UI section', False, str(e)[:200])

        # owner account must already be confirmed (email confirmation is OFF)
        owner_id = None
        try:
            owner_id = find_user_id(owner_email)
            s, b = req('GET', f'{SUPA}/auth/v1/admin/users/{owner_id}', None, admin_headers())
            confirmed_at = J(b).get('email_confirmed_at')
            check('owner account confirmed at signup (confirmation off)',
                  s == 200 and owner_id is not None and bool(confirmed_at),
                  f'HTTP {s} email_confirmed_at={confirmed_at}')
            to_delete_users.append(owner_id)
            s, b = req('POST', f'{SUPA}/auth/v1/token?grant_type=password',
                       {'email': owner_email, 'password': owner_pw}, {'apikey': PUB})
            users['owner'] = {'id': owner_id, 'email': owner_email, 'password': owner_pw,
                              'jwt': J(b).get('access_token', '')}
        except Exception as e:
            check('owner confirm step', False, str(e)[:200])

        # ---------- 3. UI login -> onboarding (no churches yet) ----------
        try:
            ok = login_ui(owner, owner_email, owner_pw)
            check('login UI: owner signs in', '/login' not in owner.url, owner.url)
            check('login UI: lands on onboarding with zero churches',
                  wait_url(owner, '/onboarding', 15))
        except Exception as e:
            check('login/onboarding section', False, str(e)[:200])

        # ---------- 4. onboarding: create church A via UI ----------
        try:
            owner.fill('input[placeholder="e.g. Grace Church Kampala"]', churchA)
            slug_ir = owner.locator('input[placeholder="grace-church-kampala"]')
            deadline = time.time() + 10
            while time.time() < deadline and not slug_ir.input_value():
                page_wait(owner)
            slugA = slug_ir.input_value()
            check('onboarding: slug auto-derived from church name', bool(slugA), slugA or '')
            owner.get_by_role('button', name='Create my church').click()
            ok = wait_url(owner, f'/{slugA}', 25)
            t = body_text(owner)
            check('onboarding: lands on church A dashboard', ok and churchA in t, owner.url)
            check('dashboard: stats + services panel',
                  'on screen now' in t.lower() and 'No services yet' in t)
            shot(owner, 'dashboard')
            s, b = req('GET', f'{SUPA}/rest/v1/tenants?slug=eq.{slugA}', None,
                       {**admin_headers(), 'Accept-Profile': 'projection'})
            rows = J(b) if isinstance(J(b), list) else []
            tidA = rows[0]['id'] if rows else None
            if tidA:
                to_delete_tenants.append(tidA)
            check('church A persisted in DB', tidA is not None, f'HTTP {s}')
        except Exception as e:
            check('onboarding section', False, str(e)[:250])

        # ---------- 5. dashboard services: add + go live ----------
        service_title = f'Sunday Celebration {TS}'
        try:
            if not slugA:
                raise RuntimeError('skip: church A was not created')
            owner.fill('input[placeholder="e.g. Sunday Service"]', service_title)
            owner.get_by_role('button', name='Add service').click()
            check('services: new service appears on dashboard',
                  wait_text(owner, service_title, timeout=20))
            owner.get_by_role('button', name='Go live').first.click()
            page_wait(owner, 1200)
            t = body_text(owner)
            check('services: service goes LIVE', 'live' in t.lower() and service_title in t)
        except Exception as e:
            check('services section', False, str(e)[:250])

        # ---------- 6. display screen baseline (idle) ----------
        disp = owner_ctx.new_page(); wire_page(disp, 'display')
        try:
            if not slugA:
                raise RuntimeError('skip: church A was not created')
            disp.goto(f'{BASE}/{slugA}/display', wait_until='domcontentloaded', timeout=30000)
            ok = wait_text(disp, churchA, timeout=20)
            check('display: idle screen shows church name before projection', ok)
        except Exception as e:
            check('display baseline section', False, str(e)[:200])

        # ---------- 7. control: reference -> browser -> announcement -> themes ----------
        ref_label = None
        try:
            owner.goto(f'{BASE}/{slugA}/control', wait_until='domcontentloaded', timeout=30000)
            ok = wait_text(owner, 'verses loaded', timeout=40)
            t = body_text(owner)
            check('control: verse library loaded', ok)
            svc_opts, all_opts = [], []
            deadline = time.time() + 15
            while time.time() < deadline and not svc_opts:
                all_opts = []
                for sel in owner.locator('select').all():
                    try:
                        opts = sel.locator('option').all_inner_texts()
                    except Exception:
                        opts = []
                    all_opts.extend(opts)
                    if any(service_title in o for o in opts):
                        svc_opts = opts
                        break
                if not svc_opts:
                    page_wait(owner, 700)
            check('control: live service listed in service picker',
                  any(service_title in o for o in svc_opts),
                  f'options seen: {all_opts[:8]}')

            btn, txt = find_button(owner, lambda x: 'Yokaana 3:16' in x)
            check('reference: project button shows a reference (default John 3:16)',
                  btn is not None and '3:16' in txt, txt)
            ref_label = txt.replace('▶ Project', '').strip() if txt else ''
            # preview pane Luganda text (snippet for display assertions)
            lug_snippet = ''
            deadline = time.time() + 15
            while time.time() < deadline:
                loc = owner.locator('.monitor-lug')
                if loc.count():
                    cand = (loc.first.inner_text(timeout=5000) or '').strip()
                    if len(cand) > 25 and 'Pick a reference' not in cand:
                        lug_snippet = cand[:28]
                        break
                page_wait(owner, 500)
            check('reference: bilingual preview rendered', bool(lug_snippet),
                  lug_snippet[:40])
            # fresh locator re-resolves the current DOM node (element handles
            # from an earlier scan go stale when React re-renders the button)
            owner.get_by_role('button', name='Yokaana 3:16').first.click()
            ok = wait_text(disp, ref_label, timeout=20) if ref_label else False
            ok2 = wait_text(disp, lug_snippet[:20], timeout=10) if lug_snippet else False
            check('display: projected reference + Luganda text on screen', ok and ok2,
                  f'ref={ref_label!r}')
            shot(disp, 'display_scripture')

            # chapter/verse chips: John 1:2
            panel = owner.locator('#browser-panel')
            ones = panel.get_by_role('button', name='1', exact=True)
            ones.nth(0).click()  # chapter 1 chip
            page_wait(owner, 800)
            twos = panel.get_by_role('button', name='2', exact=True)
            twos.nth(1).click()  # verse 2 chip (second '2' in DOM order)
            btn2, txt2 = find_button(owner, lambda x: x.startswith('▶ Project') and ':2' in x)
            check('reference: chapter/verse chips change target to 1:2',
                  btn2 is not None, txt2)
            if btn2:
                ref_label = txt2.replace('▶ Project', '').strip()
                owner.get_by_role('button', name=re.compile(r'Project\s+Yokaana 1:2')).first.click()
                check('display: verse 1:2 projected after chip picking',
                      wait_text(disp, ref_label, timeout=20), ref_label)

            # manual keyword search -> tap verse -> display
            owner.fill('input[placeholder^="Reference or keyword"]', 'Katonda')
            owner.get_by_role('button', name='Search', exact=True).click()
            cards = owner.locator('.verse-card')
            deadline = time.time() + 25
            while time.time() < deadline and cards.count() == 0:
                page_wait(owner, 500)
            check('browser search: keyword search returns verse cards', cards.count() > 0,
                  f'cards={cards.count()}')
            if cards.count():
                card_txt = cards.first.inner_text(timeout=8000)
                m = re.search(r'[A-Z][\w ]* \d+:\d+', card_txt)
                found_ref = m.group(0) if m else ''
                cards.first.click()
                ok = wait_text(disp, found_ref, timeout=20) if found_ref else False
                check('browser search: tapped verse reaches display', ok, found_ref)

            # quick announcement
            ann_title = f'Fulltest Announcement {TS}'
            ann_body = 'Welcome to the Fulltest Church service'
            owner.fill('input[placeholder="e.g. Offering"]', ann_title)
            owner.fill('textarea[placeholder^="Any announcement"]', ann_body)
            owner.get_by_role('button', name='Project announcement').click()
            ok = wait_text(disp, ann_title, timeout=20) and wait_text(disp, ann_body, timeout=10)
            check('announcement: title + body on display', ok)

            # theme swatch -> reproject -> display root style changes
            style_before = disp.locator('.display-root').get_attribute('style') or ''
            owner.get_by_role('button', name='Sunrise Amber').click()
            page_wait(owner, 600)
            stored = None
            deadline = time.time() + 12
            while time.time() < deadline:
                s2, b2 = rest_get(f'tenants?id=eq.{tidA}&select=settings', users['owner']['jwt'])
                rows2 = J(b2) if isinstance(J(b2), list) else []
                if rows2:
                    stored = (((rows2[0].get('settings') or {}).get('prefs') or {}).get('displayTheme'))
                if stored == 'sunrise':
                    break
                page_wait(owner, 500)
            check('theme: swatch selection persisted per-church (tenant settings)', stored == 'sunrise', str(stored))
            owner.get_by_role('button', name='Project announcement').click()
            deadline = time.time() + 20
            style_after = ''
            while time.time() < deadline:
                style_after = disp.locator('.display-root').get_attribute('style') or ''
                if style_after != style_before and 'gradient' in style_after:
                    break
                page_wait(disp, 500)
            check('theme: display background switches to Sunrise Amber',
                  'gradient' in style_after and style_after != style_before,
                  style_after[:80])

            # blank then idle
            owner.get_by_role('button', name='Blank screen').click()
            ok = wait_text(disp, ann_title, timeout=15, present=False)
            check('blank: announcement cleared from display', ok)
            owner.get_by_role('button', name='Idle screen').click()
            check('idle: church holding screen returns',
                  wait_text(disp, churchA, timeout=15))
        except Exception as e:
            check('control section', False, str(e)[:250])

        # ---------- 8. songs: add, search, backgrounds, project, setlist ----------
        song_title = f'Fulltest Song {TS}'
        line1, line2, line3 = ('Tukutendereze Katonda wange',
                               'Yesu mulungi waffe ennyo',
                               'Omwoyo Mutukuvu ajja kati')
        try:
            owner.goto(f'{BASE}/{slugA}/songs', wait_until='domcontentloaded', timeout=30000)
            ok = wait_text(owner, 'Songs & setlists', timeout=20)
            thumbs_deadline = time.time() + 30
            while time.time() < thumbs_deadline and owner.locator('.bg-thumb').count() < 5:
                page_wait(owner, 600)
            n_thumbs = owner.locator('.bg-thumb').count()
            check('songs: worship background picker loaded (thumbs)', n_thumbs > 5,
                  f'thumbs={n_thumbs}')
            owner.locator('.bg-thumb').nth(1).click()  # first real photo
            ok = wait_text(owner, 'Selected:', timeout=10)
            check('songs: background photo selectable', ok)

            form = owner.locator('section', has_text='Add a song').locator('form').first
            form.locator('input').nth(0).fill(song_title)
            form.locator('input').nth(1).fill('Fulltest Team')
            form.locator('textarea').nth(0).fill(f'{line1}\n{line2}\n{line3}')
            form.locator('textarea').nth(1).fill(
                'We praise our God always\nJesus is our saviour\nThe Holy Spirit comes')
            form.get_by_role('button', name='Add song').click()
            row = owner.locator('.song-row', has_text=song_title)
            deadline = time.time() + 20
            while time.time() < deadline and row.count() == 0:
                page_wait(owner, 500)
            check('songs: added song appears in library', row.count() > 0)

            search = owner.locator('input[placeholder^="Title, author"]')
            search.fill('zzzqqq-nomatch')
            check('songs: search with no match shows empty state',
                  wait_text(owner, 'No songs match', timeout=10))
            search.fill('')
            page_wait(owner, 600)
            check('songs: clearing search restores library', row.count() > 0)

            row.first.get_by_role('button', name='Project').click()
            ok = wait_text(disp, song_title, timeout=20) and wait_text(disp, line1, timeout=10)
            check('songs: projected song title + first line on display', ok)
            dstyle = disp.locator('.display-root').get_attribute('style') or ''
            check('songs: selected background photo applied on display',
                  'url(' in dstyle, dstyle[:90])
            shot(disp, 'display_lyrics')

            owner.get_by_role('button', name=re.compile(r'Next')).click()
            check('songs: Next steps to line 2 on display',
                  wait_text(disp, line2, timeout=15))
            owner.get_by_role('button', name=re.compile(r'Prev')).click()
            check('songs: Prev steps back to line 1',
                  wait_text(disp, line1, timeout=15))
            owner.get_by_role('button', name=re.compile(r'Auto-advance')).click()
            check('songs: auto-advance timer moves to line 2',
                  wait_text(disp, line2, timeout=15))
            owner.get_by_role('button', name=re.compile(r'Auto on')).click()
            page_wait(owner, 500)

            owner.fill('input[placeholder="e.g. Sunday morning worship"]',
                       f'Fulltest Setlist {TS}')
            owner.get_by_role('button', name='Create setlist').click()
            ok = wait_text(owner, 'No songs in this setlist yet', timeout=20)
            check('setlists: setlist created and active', ok)
            check('setlists: song added to setlist',
                  select_with_option(owner, song_title))
            owner.get_by_role('button', name='+ Add song').click()
            item_row = owner.locator('.list-row', has_text=song_title).last
            deadline = time.time() + 15
            while time.time() < deadline and item_row.count() == 0:
                page_wait(owner, 400)
            check('setlists: item listed with song title', item_row.count() > 0)
            if item_row.count():
                item_row.get_by_role('button', name='▶', exact=True).click()
                page_wait(owner, 800)
                check('setlists: project from setlist item keeps song on screen',
                      wait_text(disp, song_title, timeout=5))
                item_row.get_by_role('button', name='Remove', exact=True).click()
                check('setlists: item removable',
                      wait_text(owner, 'No songs in this setlist yet', timeout=15))

            # throwaway song delete loop
            del_title = f'Delete Me {TS}'
            form.locator('input').nth(0).fill(del_title)
            form.locator('textarea').nth(0).fill('Twala okwebaza Katonda')
            form.get_by_role('button', name='Add song').click()
            drow = owner.locator('.song-row', has_text=del_title)
            deadline = time.time() + 15
            while time.time() < deadline and drow.count() == 0:
                page_wait(owner, 400)
            if drow.count():
                drow.first.get_by_role('button', name='Delete').click()
                deadline = time.time() + 15
                while time.time() < deadline and drow.count() > 0:
                    page_wait(owner, 400)
            check('songs: delete removes song from library', drow.count() == 0)
            shot(owner, 'songs')
        except Exception as e:
            check('songs section', False, str(e)[:250])

        # ---------- 9. settings: profile save, displays, invites ----------
        try:
            owner.goto(f'{BASE}/{slugA}/settings', wait_until='domcontentloaded', timeout=30000)
            check('settings: page loads with church profile',
                  wait_text(owner, 'Church profile', timeout=20))
            prof = owner.locator('section', has_text='Church profile').locator('form').first
            orig_name = prof.locator('input').nth(0).input_value()
            prof.locator('input').nth(0).fill(orig_name + ' Hall')
            owner.get_by_role('button', name='Save settings').click()
            check('settings: profile rename saves',
                  wait_text(owner, 'Church settings saved', timeout=15)
                  and wait_text(owner, 'Hall', timeout=10))
            prof.locator('input').nth(0).fill(orig_name)
            owner.get_by_role('button', name='Save settings').click()
            check('settings: profile name restored',
                  wait_text(owner, 'Church settings saved', timeout=15))

            disp_section = owner.locator('section', has_text='Displays / projectors')
            dform = disp_section.locator('form').first
            new_disp = f'Fulltest Overflow {TS}'
            dform.locator('input').nth(0).fill(new_disp)
            dform.locator('input').nth(1).fill('Fulltest youth hall')
            owner.get_by_role('button', name='Add display').click()
            check('settings: new display added',
                  wait_text(owner, new_disp, timeout=15))
            row_new = disp_section.locator('.list-row', has_text=new_disp)
            def row_is_default(row):
                return row.locator('.badge', has_text='default').count() > 0
            orig_default_row = None
            for r in disp_section.locator('.list-row').all():
                if row_is_default(r):
                    orig_default_row = r
                    break
            row_new.first.get_by_role('button', name='Make default').click()
            deadline = time.time() + 15
            switched = False
            while time.time() < deadline:
                if disp_section.locator('.list-row', has_text=new_disp).first.locator('.badge', has_text='default').count() > 0:
                    switched = True
                    break
                page_wait(owner, 500)
            check('settings: make-default switches default badge to new display', switched)
            restored = False
            if orig_default_row is not None:
                orig_default_row.get_by_role('button', name='Make default').click()
                deadline = time.time() + 15
                while time.time() < deadline:
                    if row_is_default(orig_default_row):
                        restored = True
                        break
                    page_wait(owner, 500)
            check('settings: original display restored as default', restored)
            row_new.first.get_by_role('button', name='Delete').click()
            deadline = time.time() + 15
            while time.time() < deadline and disp_section.locator('.list-row', has_text=new_disp).count() > 0:
                page_wait(owner, 400)
            check('settings: display deleted', disp_section.locator('.list-row', has_text=new_disp).count() == 0)

            def make_invite(email, role_label):
                def wait_link(timeout=15):
                    # Wait for the <code> one-time link itself (the status text
                    # from a previous invite lingers and would false-match).
                    deadline = time.time() + timeout
                    while time.time() < deadline:
                        codes = owner.locator('code', has_text='/join/')
                        if codes.count():
                            txt = codes.first.inner_text(timeout=3000)
                            if '/join/' in txt and len(txt) > 20:
                                return txt
                        page_wait(owner, 400)
                    return ''
                owner.fill('input[placeholder="teammate@church.org"]', email)
                invite_form = owner.locator('form', has_text='Create invite').first
                invite_form.locator('select').first.select_option(label=role_label)
                owner.get_by_role('button', name='Create invite').click()
                link = wait_link()
                if not link:
                    err_loc = owner.locator('.alert-error')
                    diag = err_loc.first.inner_text(timeout=3000) if err_loc.count() else ''
                    info(f'invite retry diagnostic for {email}', diag[:200])
                    owner.get_by_role('button', name='Create invite').click()
                    link = wait_link()
                return link

            op_link = make_invite(users['operator']['email'], 'Operator (projectionist)')
            check('invites: operator invite created with one-time link',
                  bool(op_link and '/join/' in op_link), (op_link or '')[:80])
            check('invites: operator listed as pending',
                  wait_text(owner, users['operator']['email'], timeout=10))
            viewer_link = make_invite(users['viewer']['email'], 'Viewer (display only)')
            check('invites: viewer invite created with one-time link',
                  bool(viewer_link and '/join/' in viewer_link), (viewer_link or '')[:80])
            check('invites: subscription section visible to owner',
                  wait_text(owner, 'Free plan', timeout=10))
        except Exception as e:
            check('settings section', False, str(e)[:250])

        # ---------- 10. join flows: wrong email, operator, reuse, viewer ----------
        op_ctx = browser.new_context()
        opage = op_ctx.new_page(); wire_page(opage, 'operator')
        try:
            if not op_link:
                raise RuntimeError('skip: no operator invite link (settings failed)')
            login_ui(opage, users['outsider']['email'], users['outsider']['password'])
            opage.goto(op_link, wait_until='domcontentloaded', timeout=30000)
            opage.get_by_role('button', name='Accept invitation & join church').click()
            check('join: wrong-email accept denied with explanation',
                  wait_text(opage, 'different email', timeout=20))
        except Exception as e:
            check('join wrong-email section', False, str(e)[:200])

        try:
            if not op_link:
                raise RuntimeError('skip: no operator invite link (settings failed)')
            op_ctx.clear_cookies()
            login_ui(opage, users['operator']['email'], users['operator']['password'])
            opage.goto(op_link, wait_until='domcontentloaded', timeout=30000)
            opage.get_by_role('button', name='Accept invitation & join church').click()
            ok = wait_text(opage, 'Welcome to', timeout=20)
            check('join: correct invited email accepted as operator', ok)
            opage.get_by_role('link', name='Open your church').click()
            ok = wait_url(opage, f'/{slugA}', 15)
            t = body_text(opage)
            check('join: operator lands on dashboard with operator badge',
                  ok and 'Operator (projectionist)' in t, opage.url)
            # token reuse denied
            opage.goto(op_link, wait_until='domcontentloaded', timeout=30000)
            btn = opage.get_by_role('button', name='Accept invitation & join church')
            if btn.count() and btn.first.is_visible():
                btn.first.click()
            check('join: used invitation cannot be reused',
                  wait_text(opage, 'already used', timeout=20))
        except Exception as e:
            check('join operator section', False, str(e)[:250])

        viewer_ctx = browser.new_context()
        vpage = viewer_ctx.new_page(); wire_page(vpage, 'viewer')
        try:
            if not viewer_link:
                raise RuntimeError('skip: no viewer invite link (settings failed)')
            login_ui(vpage, users['viewer']['email'], users['viewer']['password'])
            vpage.goto(viewer_link, wait_until='domcontentloaded', timeout=30000)
            vpage.get_by_role('button', name='Accept invitation & join church').click()
            ok = wait_text(vpage, 'Welcome to', timeout=20)
            vpage.get_by_role('link', name='Open your church').click()
            gone = wait_url(vpage, f'/{slugA}', 15)
            t = body_text(vpage)
            check('join: viewer accepted + dashboard badge',
                  ok and gone and 'Viewer (display only)' in t, vpage.url)
        except Exception as e:
            check('join viewer section', False, str(e)[:250])

        # ---------- 11. operator permissions through the UI ----------
        try:
            opage.goto(f'{BASE}/{slugA}/songs', wait_until='domcontentloaded', timeout=30000)
            wait_text(opage, 'Add a song', timeout=20)
            oform = opage.locator('section', has_text='Add a song').locator('form').first
            check('operator: add-song form enabled',
                  oform.get_by_role('button', name='Add song').is_enabled())
            op_song = f'Operator Song {TS}'
            oform.locator('input').nth(0).fill(op_song)
            oform.locator('textarea').nth(0).fill('Operator atukuzibwa Yesu')
            oform.get_by_role('button', name='Add song').click()
            check('operator: can add a song to the shared library',
                  wait_text(opage, op_song, timeout=20))
            opage.goto(f'{BASE}/{slugA}', wait_until='domcontentloaded', timeout=30000)
            opage.fill('input[placeholder="e.g. Sunday Service"]', f'Operator Service {TS}')
            opage.get_by_role('button', name='Add service').click()
            check('operator: can create a service from dashboard',
                  wait_text(opage, f'Operator Service {TS}', timeout=20))
            opage.goto(f'{BASE}/{slugA}/billing', wait_until='domcontentloaded', timeout=30000)
            page_wait(opage, 2500)
            check('operator: billing page shows no checkout controls',
                  'Pay with Mobile Money' not in body_text(opage))
            opage.goto(f'{BASE}/{slugA}/settings', wait_until='domcontentloaded', timeout=30000)
            wait_text(opage, 'Church profile', timeout=20)
            check('operator: settings save disabled (admin-only)',
                  opage.get_by_role('button', name='Save settings').is_disabled())
            check('operator: no invite form in settings',
                  opage.locator('input[placeholder="teammate@church.org"]').count() == 0)
        except Exception as e:
            check('operator permissions section', False, str(e)[:250])

        # owner changes operator role viewer->operator (role management UI)
        try:
            owner.goto(f'{BASE}/{slugA}/settings', wait_until='domcontentloaded', timeout=30000)
            wait_text(owner, 'Team & roles', timeout=20)
            team = owner.locator('section', has_text='Team & roles')
            orow = team.locator('.list-row', has_text=users['operator']['email']).first
            role_sel = orow.locator('select[aria-label="Role"]')
            role_sel.select_option(label='Viewer (display only)')
            check('roles: owner changes member role to Viewer',
                  wait_text(owner, 'Member role updated', timeout=15))
            role_sel.select_option(label='Operator (projectionist)')
            check('roles: owner changes member role back to Operator',
                  wait_text(owner, 'Member role updated', timeout=15))
        except Exception as e:
            check('role management section', False, str(e)[:250])

        # ---------- 12. viewer read-only surfaces ----------
        try:
            vpage.goto(f'{BASE}/{slugA}', wait_until='domcontentloaded', timeout=30000)
            check('viewer: dashboard hides service-creation form',
                  vpage.locator('input[placeholder="e.g. Sunday Service"]').count() == 0
                  and "can’t create services" in body_text(vpage).replace("'", '’'))
            vpage.goto(f'{BASE}/{slugA}/control', wait_until='domcontentloaded', timeout=30000)
            ok = wait_text(vpage, 'read-only', timeout=25)
            btn, txt = find_button(vpage, lambda x: x.startswith('▶ Project'), timeout=10)
            check('viewer: control is read-only (notice + disabled project)',
                  ok and btn is not None and btn.is_disabled(), txt[:40])
            vpage.goto(f'{BASE}/{slugA}/songs', wait_until='domcontentloaded', timeout=30000)
            t = body_text(vpage)
            add_btn = vpage.locator('section', has_text='Add a song').get_by_role(
                'button', name='Add song')
            check('viewer: songs read-only (notice + disabled add)',
                  "can’t add songs" in t.replace("'", '’')
                  and add_btn.count() > 0 and add_btn.first.is_disabled())
            vpage.goto(f'{BASE}/{slugA}/settings', wait_until='domcontentloaded', timeout=30000)
            wait_text(vpage, 'Church profile', timeout=20)
            check('viewer: settings save disabled + no invite form',
                  vpage.get_by_role('button', name='Save settings').is_disabled()
                  and vpage.locator('input[placeholder="teammate@church.org"]').count() == 0)
            vpage.goto(f'{BASE}/{slugA}/billing', wait_until='domcontentloaded', timeout=30000)
            page_wait(vpage, 2500)
            check('viewer: billing page exposes no payment controls',
                  'Pay with Mobile Money' not in body_text(vpage))
        except Exception as e:
            check('viewer permissions section', False, str(e)[:250])

        # ---------- 13. billing checkout via UI (mock Na'jiki) ----------
        try:
            owner.goto(f'{BASE}/{slugA}/billing', wait_until='domcontentloaded', timeout=30000)
            check('billing: owner sees Free current plan',
                  wait_text(owner, 'Current plan:', timeout=25)
                  and 'Current plan: Free' in body_text(owner))
            phones = owner.locator('input[placeholder="0772123456"]')
            check('billing: two paid plan phone inputs (Starter + Growth)',
                  phones.count() == 2, f'count={phones.count()}')
            phones.nth(0).fill('0772123456')
            owner.get_by_role('button', name='Pay with Mobile Money').first.click()
            check('billing: Starter checkout confirmed via gateway polling',
                  wait_text(owner, 'Payment confirmed', timeout=90))
            check('billing: plan switches to Starter',
                  wait_text(owner, 'Current plan: Starter', timeout=20))
            t = body_text(owner)
            idx = t.find('Recent payments')
            check('billing: recent payments lists the Starter payment',
                  idx >= 0 and 'starter' in t[idx:idx + 600].lower())
            owner.get_by_role('button', name='Pay with Mobile Money').first.click()
            check('billing: Growth upgrade confirmed',
                  wait_text(owner, 'Payment confirmed', timeout=90))
            check('billing: plan switches to Growth',
                  wait_text(owner, 'Current plan: Growth', timeout=20))
            owner.reload(wait_until='domcontentloaded')
            check('billing: Growth persists across reload',
                  wait_text(owner, 'Current plan: Growth', timeout=25))
            shot(owner, 'billing_growth')
        except Exception as e:
            check('billing UI section', False, str(e)[:250])

        # ---------- 14. API cross-checks (same data the UI produced) ----------
        try:
            jwt = users['owner']['jwt']
            s, b = req('GET', f'{BASE}/api/billing?tenantId={tidA}', None,
                       {'apikey': PUB, 'Authorization': f'Bearer {jwt}'})
            sub = (J(b) or {}).get('subscription') or {}
            check('api: billing overview agrees plan=growth',
                  s == 200 and sub.get('plan') == 'growth', f'HTTP {s} plan={sub.get("plan")}')

            s, b = req('POST', f'{BASE}/api/sunbird/translate',
                       {'text': 'Mukama Katonda wange', 'sourceLanguage': 'lug',
                        'targetLanguage': 'eng', 'tenantId': tidA},
                       {'apikey': PUB, 'Authorization': f'Bearer {jwt}'})
            tr = (J(b) or {}).get('translation') or ''
            check('api: lug->eng translate returns text', s == 200 and len(tr) > 2,
                  f'HTTP {s} {tr[:60]!r}')

            s, b = multipart_post(f'{BASE}/api/sunbird/transcribe',
                                  {'language': 'lug', 'tenantId': tidA},
                                  'audio', '/tmp/lug_5s.wav', jwt)
            txt_lug = ((J(b) or {}).get('text') or '').lower()
            check('api: Luganda WAV transcribes (lug model)', s == 200 and 'kubanga' in txt_lug,
                  f'HTTP {s} {txt_lug[:70]!r}')

            s, b = multipart_post(f'{BASE}/api/sunbird/transcribe',
                                  {'language': 'eng', 'tenantId': tidA},
                                  'audio', '/tmp/eng_v2.wav', jwt)
            txt_eng = ((J(b) or {}).get('text') or '').lower()
            check('api: English WAV transcribes (eng model)', s == 200 and len(txt_eng) > 8,
                  f'HTTP {s} {txt_eng[:70]!r}')

            s, b = rest_get(f'projection_history?tenant_id=eq.{tidA}&select=action'
                            f'&order=created_at.desc&limit=100', jwt)
            rows = J(b) if isinstance(J(b), list) else []
            actions = {r.get('action') for r in rows}
            check('api: projection history logged scripture/announcement/lyrics',
                  {'scripture.projected', 'announcement.projected',
                   'lyrics.projected'} <= actions, f'actions={sorted(a for a in actions if a)}')

            s, b = rest_get(f'songs?tenant_id=eq.{tidA}&select=id', jwt)
            rows = J(b) if isinstance(J(b), list) else []
            check('api: shared library holds owner+operator songs (RLS member read)',
                  s == 200 and len(rows) >= 2, f'HTTP {s} songs={len(rows)}')
        except Exception as e:
            check('api cross-check section', False, str(e)[:250])

        # ---------- 15. Auto (Luganda + English) mic loop, fake audio device ----------
        try:
            mic_browser = pw.chromium.launch(args=[
                '--use-fake-device-for-media-stream',
                '--use-file-for-fake-audio-capture=/tmp/lug_5s.wav',
                '--autoplay-policy=no-user-gesture-required'])
            mic_ctx = mic_browser.new_context(permissions=['microphone'])
            with open('/tmp/lug_5s.wav', 'rb') as fh:
                lug_bytes = fh.read()
            mic_ctx.route('**/fulltest-lug.wav',
                          lambda route: route.fulfill(body=lug_bytes,
                                                      content_type='audio/wav'))
            mic_ctx.add_init_script('''
              navigator.mediaDevices = navigator.mediaDevices || {};
              const _origGUM = navigator.mediaDevices.getUserMedia
                ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices) : null;
              navigator.mediaDevices.getUserMedia = async (constraints) => {
                if (!constraints || !constraints.audio) {
                  if (_origGUM) return _origGUM(constraints);
                  throw new Error('stub: no audio request handler');
                }
                const ctx = new (window.AudioContext || window.webkitAudioContext)();
                const resp = await fetch('/fulltest-lug.wav');
                const buf = await ctx.decodeAudioData(await resp.arrayBuffer());
                const src = ctx.createBufferSource();
                src.buffer = buf; src.loop = true;
                const dest = ctx.createMediaStreamDestination();
                src.connect(dest);
                src.start();
                try { await ctx.resume(); } catch (_) {}
                return dest.stream;
              };
            ''')
            mpage = mic_ctx.new_page(); wire_page(mpage, 'mic')
            login_ui(mpage, owner_email, owner_pw)
            mpage.goto(f'{BASE}/{slugA}/control', wait_until='domcontentloaded', timeout=30000)
            wait_text(mpage, 'verses loaded', timeout=40)
            mpage.get_by_role('button', name='Auto (Luganda + English)').click()
            mpage.get_by_role('button', name=re.compile(r'Start listening')).click()
            btn, txt = find_button(mpage, lambda x: 'Stop listening' in x, timeout=15)
            check('mic: capture starts with fake audio device', btn is not None, txt)
            transcript_box = mpage.locator('.transcript-box').first
            heard = ''
            deadline = time.time() + 75
            while time.time() < deadline:
                try:
                    heard = transcript_box.inner_text(timeout=3000)
                except Exception:
                    heard = ''
                if 'kubanga' in heard.lower():
                    break
                page_wait(mpage, 1000)
            check('mic: Auto mode transcribes Luganda speech from the mic',
                  'kubanga' in heard.lower(), heard[:90].replace('\n', ' '))
            if 'kubanga' in heard.lower():
                mpage.get_by_role('button', name='Find verse').click()
                cards = mpage.locator('.verse-card')
                deadline = time.time() + 25
                while time.time() < deadline and cards.count() == 0:
                    page_wait(mpage, 500)
                check('mic: transcript matched to verse candidates', cards.count() > 0,
                      f'cards={cards.count()}')
                if cards.count():
                    cards.first.click()
                    on_screen = False
                    deadline = time.time() + 20
                    while time.time() < deadline:
                        try:
                            if 'ON SCREEN' in cards.first.inner_text(timeout=2000).upper():
                                on_screen = True
                                break
                        except Exception:
                            pass  # cards re-render as new mic segments arrive; keep polling
                        page_wait(mpage, 500)
                    check('mic: tapped match goes ON SCREEN', on_screen)
                save_clicked = False
                deadline = time.time() + 30
                while time.time() < deadline and not save_clicked:
                    try:
                        mpage.get_by_role('button', name='Save transcript').click(timeout=5000)
                        save_clicked = True
                    except Exception:
                        page_wait(mpage, 700)  # button may be mid re-render/busy; retry
                check('mic: transcript saved to service log',
                      save_clicked and wait_text(mpage, 'Transcript saved', timeout=15))
                shot(mpage, 'control_mic_auto')
            btn2, _ = find_button(mpage, lambda x: 'Stop listening' in x, timeout=5)
            if btn2:
                btn2.click()
            # worship listen engine toggle (rolling capture, same stubbed mic)
            mpage.goto(f'{BASE}/{slugA}/songs', wait_until='domcontentloaded', timeout=30000)
            wait_text(mpage, 'Start worship listen', timeout=25)
            wait_text(mpage, '2 songs', timeout=30)  # library must be loaded first
            mpage.get_by_role('button', name=re.compile(r'Start worship listen')).click()
            check('mic: worship listen starts (LISTENING badge)',
                  wait_text(mpage, 'LISTENING', timeout=20))
            btn3, _ = find_button(mpage, lambda x: 'Stop worship listen' in x, timeout=5)
            if btn3:
                btn3.click()
                page_wait(mpage, 800)
            mic_browser.close()
        except Exception as e:
            check('mic Auto section', False, str(e)[:250])

        # ---------- 16. second church + switcher + landing list ----------
        try:
            owner.goto(BASE + '/onboarding', wait_until='domcontentloaded', timeout=30000)
            owner.fill('input[placeholder="e.g. Grace Church Kampala"]', churchB)
            slug_ir = owner.locator('input[placeholder="grace-church-kampala"]')
            deadline = time.time() + 10
            while time.time() < deadline and not slug_ir.input_value():
                page_wait(owner)
            slugB = slug_ir.input_value()
            owner.get_by_role('button', name='Create my church').click()
            ok = wait_url(owner, f'/{slugB}', 25)
            t = body_text(owner)
            stat = owner.locator('.stat', has_text='Songs').first.inner_text(timeout=8000)
            m = re.search(r'\d+', stat)
            check('church B: created via onboarding, starts with 0 songs',
                  ok and churchB in t and m and m.group(0) == '0',
                  f'slug={slugB} stat={stat!r}')
            s, b = req('GET', f'{SUPA}/rest/v1/tenants?slug=eq.{slugB}', None,
                       {**admin_headers(), 'Accept-Profile': 'projection'})
            rows = J(b) if isinstance(J(b), list) else []
            tidB = rows[0]['id'] if rows else None
            if tidB:
                to_delete_tenants.append(tidB)

            owner.locator('select[aria-label="Switch church"]').select_option(value=slugA)
            ok = wait_url(owner, f'/{slugA}', 15)
            stat = owner.locator('.stat', has_text='Songs').first.inner_text(timeout=8000)
            m = re.search(r'\d+', stat)
            check('switcher: back to church A with its songs intact',
                  ok and m and int(m.group(0)) >= 2, f'stat={stat!r}')

            owner.goto(BASE + '/', wait_until='domcontentloaded', timeout=30000)
            ok_root = wait_url(owner, '/app', 15)
            t = body_text(owner)
            check('root (signed in): passes through login to /app, both churches listed',
                  ok_root and churchA in t and churchB in t, owner.url)
        except Exception as e:
            check('second church section', False, str(e)[:250])

        # ---------- 17. logout ----------
        try:
            owner.goto(f'{BASE}/{slugA}', wait_until='domcontentloaded', timeout=30000)
            wait_text(owner, churchA, timeout=15)
            owner.get_by_role('button', name='Sign out').click()
            ok = wait_url(owner, '/login', 15)
            owner.goto(f'{BASE}/{slugA}', wait_until='domcontentloaded', timeout=30000)
            page_wait(owner, 1500)
            check('logout: sign-out works and church page re-gates to login',
                  ok and '/login' in owner.url, owner.url)
        except Exception as e:
            check('logout section', False, str(e)[:250])

        browser.close()

    info('browser page errors', f'{len(PAGE_ERRORS)}' + (f' first: {PAGE_ERRORS[0][:160]}' if PAGE_ERRORS else ''))
    cleanup()
    print(f'\nRESULT: {len(PASS)} PASS, {len(FAIL)} FAIL, {len(INFO)} INFO', flush=True)
    for name, detail in FAIL:
        print(f'  FAIL {name} :: {detail}', flush=True)
    return 1 if FAIL else 0


def page_wait(page, ms=400):
    try:
        page.wait_for_timeout(ms)
    except Exception:
        time.sleep(ms / 1000)


if __name__ == '__main__':
    raise SystemExit(main())
