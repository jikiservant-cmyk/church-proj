"""Live-console (two-window) + quick song entry + display fonts test.

Verifies the redesigned Control console: preparation pane on the LEFT,
projector output pane (live embedded Display) on the UPPER RIGHT; the song
kitchen saves songs into the library and projects them into the right pane;
Settings -> Display & fonts changes persist on the tenant and actually reach
both the embedded preview and the standalone Display screen; viewers see the
new controls disabled. Throwaway data, cleaned up afterwards.
Run while app on http://localhost:3000:  python3 scripts/test_live_console.py
"""
import json
import os
import re
import time
import urllib.error
import urllib.request
import urllib.parse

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
to_delete_users, to_delete_tenants = [], []
PAGE_ERRORS = []


def req(method, url, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if body is not None:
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


def admin_h():
    return {'apikey': SECRET, 'Authorization': f'Bearer {SECRET}'}


def create_user(label):
    email = f'liveconsole-{TS}-{label}@example.com'
    pw = f'Liveconsole-{TS}-{label}-Passw0rd!'
    s, b = req('POST', f'{SUPA}/auth/v1/admin/users',
               {'email': email, 'password': pw, 'email_confirm': True,
                'user_metadata': {'app_type': 'church_projection', 'role': 'admin',
                                  'full_name': f'Liveconsole {label}'}}, admin_h())
    uid = J(b).get('id')
    if not uid:
        raise RuntimeError(f'create_user {label} HTTP {s}: {b[:200]}')
    to_delete_users.append(uid)
    s, b = req('POST', f'{SUPA}/auth/v1/token?grant_type=password',
               {'email': email, 'password': pw}, {'apikey': PUB})
    return {'id': uid, 'email': email, 'password': pw, 'jwt': J(b).get('access_token', '')}


def body_text(page):
    try:
        return page.inner_text('body', timeout=8000)
    except Exception:
        return ''


def wait_text(page, needle, timeout=25, present=True):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if (needle.lower() in body_text(page).lower()) == present:
            return True
        page.wait_for_timeout(400)
    return False


def wait_until(fn, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if fn():
                return True
        except Exception:
            pass
        time.sleep(0.4)
    return False


def shot(page, name):
    try:
        page.screenshot(path=os.path.join(ROOT, 'screenshots', f'liveconsole_{name}.png'))
    except Exception as e:
        info(f'screenshot {name} failed', str(e)[:100])


def login(page, u):
    for _attempt in range(3):
        try:
            page.goto(f'{BASE}/login?next=%2Fapp', wait_until='domcontentloaded', timeout=60000)
            if '/login' not in page.url:
                return True  # already signed in (redirected away from the form)
            page.wait_for_selector('input[type="email"]', timeout=30000)
            page.wait_for_timeout(800)  # let React hydrate controlled inputs
            page.fill('input[type="email"]', u['email'])
            page.fill('input[type="password"]', u['password'])
            page.click('button[type="submit"]')
            if wait_until(lambda: '/login' not in page.url, 40):
                return True
        except Exception as e:
            info(f'login attempt {_attempt + 1} error', str(e)[:120])
            page.wait_for_timeout(1500)
    return '/login' not in page.url


def find_button(scope, pred, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for b in scope.get_by_role('button').all():
            try:
                t = b.inner_text(timeout=1200).strip()
            except Exception:
                continue
            if pred(t):
                return b, t
        time.sleep(0.4)
    return None, ''


def cleanup():
    for tid in to_delete_tenants:
        req('DELETE', f'{SUPA}/rest/v1/tenants?id=eq.{tid}', None,
            {**admin_h(), 'Content-Profile': 'projection'})
    for uid in to_delete_users:
        req('DELETE', f'{SUPA}/auth/v1/admin/users/{uid}', None, admin_h())
    print('cleanup done', flush=True)


def main():
    print('== live console test ==', flush=True)
    slug = f'liveconsole-{TS}'
    owner = viewer = None
    tid = None
    try:
        owner = create_user('owner')
        viewer = create_user('viewer')
        s, b = req('POST', f'{BASE}/api/tenants',
                   {'name': f'Live Console Church {TS}', 'slug': slug},
                   {'apikey': PUB, 'Authorization': f'Bearer {owner["jwt"]}'})
        t = J(b).get('tenant') or {}
        tid = t.get('id')
        if tid:
            to_delete_tenants.append(tid)
        check('setup: tenant created', s == 201 and tid is not None, f'HTTP {s}')
        # viewer profile row first (tenant_members FK -> profiles), then membership
        s, b = req('POST', f'{SUPA}/rest/v1/profiles',
                   {'id': viewer['id'], 'email': viewer['email'], 'full_name': 'Liveconsole viewer'},
                   {**admin_h(), 'Content-Profile': 'projection'})
        check('setup: viewer profile seeded', s == 201, f'HTTP {s} {b[:120]}')
        s, b = req('POST', f'{SUPA}/rest/v1/tenant_members',
                   {'tenant_id': tid, 'user_id': viewer['id'], 'role': 'viewer'},
                   {**admin_h(), 'Content-Profile': 'projection'})
        check('setup: viewer membership seeded', s == 201, f'HTTP {s}')
    except Exception as e:
        check('setup', False, str(e)[:200])

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
        page = ctx.new_page()
        page.set_default_timeout(15000)
        page.on('dialog', lambda d: d.accept())
        page.on('pageerror', lambda e: PAGE_ERRORS.append(str(e)))

        try:
            check('login: owner signs in', login(page, owner))
            page.goto(f'{BASE}/{slug}/control', wait_until='domcontentloaded', timeout=30000)
            check('control: verses loaded', wait_text(page, 'verses loaded', 40))

            prep = page.locator('.prep-pane')
            proj = page.locator('.projector-pane')
            check('layout: prep pane + projector pane both present',
                  prep.count() == 1 and proj.count() == 1)
            pb, jb = prep.bounding_box(), proj.bounding_box()
            check('layout: projector pane is UPPER RIGHT of prep pane',
                  pb is not None and jb is not None
                  and jb['x'] > pb['x'] + pb['width'] * 0.5
                  and jb['y'] < pb['y'] + 250,
                  f'prep=({pb["x"]:.0f},{pb["y"]:.0f},{pb["width"]:.0f}w) proj=({jb["x"]:.0f},{jb["y"]:.0f},{jb["width"]:.0f}w)' if pb and jb else '')
            check('layout: reference panel lives in LEFT pane',
                  page.locator('.prep-pane #reference-panel').count() == 1)
            check('layout: song kitchen lives in LEFT pane',
                  page.locator('.prep-pane #quick-song-entry').count() == 1)
            frame = page.locator('.projector-frame')
            fb = frame.bounding_box()
            ratio = (fb['height'] / fb['width']) if fb and fb['width'] else 0
            check('layout: projector frame is 16:9', abs(ratio - 9 / 16) < 0.03,
                  f'ratio={ratio:.3f} {fb["width"]:.0f}x{fb["height"]:.0f}' if fb else '')
            check('layout: PROJECTOR OUTPUT tag shown',
                  wait_text(page, 'PROJECTOR OUTPUT', 10))
            shot(page, 'control_layout')
        except Exception as e:
            check('layout section', False, str(e)[:250])

        # ---- embedded projector mirror: project reference, right pane updates ----
        try:
            # wait until BOTH display pickers have settled on the default display:
            # the prep select holds a real value and the embedded pane is live.
            wait_until(lambda: bool(page.evaluate(
                "() => { const s = document.querySelector('.prep-pane select'); return s && s.value; }")), 25)
            btn, txt = find_button(page, lambda x: 'Yokaana 3:16' in x)
            check('mirror: project-reference button ready', btn is not None, txt)
            lug_txt = ''
            def grab_lug():
                loc = page.locator('.prep-pane .monitor-lug')
                if loc.count() and len((loc.first.inner_text(timeout=3000) or '').strip()) > 25:
                    return loc.first.inner_text(timeout=3000).strip()
                return ''
            wait_until(lambda: bool(grab_lug()), 15)
            lug_txt = grab_lug()
            if btn:
                # fresh locator: re-resolves the CURRENT DOM node (handles from
                # an earlier scan can go stale when React re-renders the button)
                page.get_by_role('button', name='Yokaana 3:16').first.click()
            proj = page.locator('.projector-pane')
            ok = wait_until(lambda: 'yokaana 3:16' in proj.inner_text(timeout=3000).lower(), 35)
            ok2 = wait_until(lambda: lug_txt[:24].lower() in proj.inner_text(timeout=3000).lower(), 10) if lug_txt else False
            snippet = ''
            if not (ok and ok2):
                try:
                    snippet = proj.inner_text(timeout=3000)[:160].replace('\n', ' | ')
                except Exception:
                    snippet = '(pane unreadable)'
            check('mirror: embedded projector pane shows projected verse (no new window)', ok and ok2,
                  f'ref_ok={ok} lug_ok={ok2} pane={snippet!r}')
        except Exception as e:
            check('mirror section', False, str(e)[:250])

        # ---- song kitchen: save a song, project it into the right pane ----
        song_title = f'Kitchen Song {TS}'
        line1 = 'Tukutendereze Katonda wange'
        try:
            kitchen = page.locator('#quick-song-entry')
            kitchen.locator('input').nth(0).fill(song_title)
            kitchen.locator('textarea').nth(0).fill(f'{line1}\nYesu mulungi waffe')
            kitchen.locator('textarea').nth(1).fill('We praise our God always\nJesus is our saviour')
            kitchen.get_by_role('button', name=re.compile(r'Save song')).click()
            check('kitchen: save confirmation shown',
                  wait_text(page, 'Song saved to your church library', 20))
            row = kitchen.locator('.list-row', has_text=song_title)
            check('kitchen: saved song appears in recent list',
                  wait_until(lambda: row.count() > 0, 15))
            s, b = req('GET', f'{SUPA}/rest/v1/songs?tenant_id=eq.{tid}&title=eq.{urllib.parse.quote(song_title)}&select=id,title',
                       None, {'apikey': PUB, 'Authorization': f'Bearer {owner["jwt"]}',
                              'Accept-Profile': 'projection'})
            rows = J(b) if isinstance(J(b), list) else []
            check('kitchen: song persisted in DB library', s == 200 and len(rows) == 1,
                  f'HTTP {s} rows={len(rows)}')
            if row.count():
                row.first.get_by_role('button', name=re.compile(r'Project')).click()
            proj = page.locator('.projector-pane')
            ok = wait_until(lambda: song_title.lower() in proj.inner_text(timeout=3000).lower()
                            and line1.lower() in proj.inner_text(timeout=3000).lower(), 25)
            check('kitchen: projected song lands in projector pane', ok)
            shot(page, 'control_song_projected')
        except Exception as e:
            check('kitchen section', False, str(e)[:250])

        # ---- settings: fonts ----
        try:
            page.goto(f'{BASE}/{slug}/settings', wait_until='domcontentloaded', timeout=30000)
            check('fonts: section present', wait_text(page, 'Display & fonts', 25))
            section = page.locator('#display-settings')
            selects = section.locator('select')
            selects.nth(0).select_option(label='Classic Serif — traditional hymn-book')
            selects.nth(2).select_option(value='1.3')   # scripture size XL
            selects.nth(3).select_option(value='1.15')  # lyrics size L
            selects.nth(5).select_option(value='1.7')   # spacious line spacing
            preview_font = page.locator('.font-preview').evaluate(
                "el => getComputedStyle(el).fontFamily")
            check('fonts: live preview follows font choice', 'Georgia' in preview_font,
                  preview_font[:60])
            section.get_by_role('button', name='Save display settings').click()
            check('fonts: save confirmation shown',
                  wait_text(page, 'Display settings saved', 20))
            s, b = req('GET', f'{SUPA}/rest/v1/tenants?id=eq.{tid}&select=settings',
                       None, {'apikey': PUB, 'Authorization': f'Bearer {owner["jwt"]}',
                              'Accept-Profile': 'projection'})
            rows = J(b) if isinstance(J(b), list) else []
            disp = (rows[0].get('settings') or {}).get('display') or {}
            check('fonts: persisted on tenant.settings.display',
                  disp.get('fontFamily') == 'serif' and abs(float(disp.get('scriptureScale', 0)) - 1.3) < 0.01
                  and abs(float(disp.get('lineHeight', 0)) - 1.7) < 0.01,
                  str(disp))
            shot(page, 'settings_fonts')
        except Exception as e:
            check('fonts settings section', False, str(e)[:250])

        # ---- settings reach the standalone Display screen ----
        try:
            page.goto(f'{BASE}/{slug}/control', wait_until='domcontentloaded', timeout=30000)
            wait_text(page, 'verses loaded', 40)
            btn, txt = find_button(page, lambda x: 'Yokaana 3:16' in x)
            if btn:
                # fresh locator: re-resolves the CURRENT DOM node (handles from
                # an earlier scan can go stale when React re-renders the button)
                page.get_by_role('button', name='Yokaana 3:16').first.click()
            disp_page = ctx.new_page()
            disp_page.set_default_timeout(15000)
            disp_page.goto(f'{BASE}/{slug}/display', wait_until='domcontentloaded', timeout=30000)
            lug_loc = disp_page.locator('.lug-text')
            ok = wait_until(lambda: lug_loc.count() > 0 and len(lug_loc.first.inner_text(timeout=3000).strip()) > 20, 30)
            font = size = None
            if ok:
                st = lug_loc.first.evaluate(
                    "el => { const cs = getComputedStyle(el); return {font: cs.fontFamily, size: parseFloat(cs.fontSize)} }")
                font, size = st.get('font', ''), st.get('size', 0)
            check('display: serif font + XL scripture reaches projector screen',
                  ok and 'Georgia' in (font or '') and (size or 0) > 34,
                  f'font={str(font)[:50]} size={size}')
            disp_page.close()
        except Exception as e:
            check('display fonts section', False, str(e)[:250])

        # ---- viewer: new controls disabled ----
        try:
            ctx2 = browser.new_context()
            vpage = ctx2.new_page()
            vpage.set_default_timeout(15000)
            vpage.on('dialog', lambda d: d.accept())
            login(vpage, viewer)
            vpage.goto(f'{BASE}/{slug}/control', wait_until='domcontentloaded', timeout=30000)
            wait_text(vpage, 'verses loaded', 40)
            kitchen = vpage.locator('#quick-song-entry')
            title_input = kitchen.locator('input').nth(0)
            check('viewer: song kitchen inputs disabled',
                  kitchen.count() == 1 and title_input.is_disabled())
            vpage.goto(f'{BASE}/{slug}/settings', wait_until='domcontentloaded', timeout=30000)
            wait_text(vpage, 'Display & fonts', 25)
            btn = vpage.locator('#display-settings').get_by_role('button', name='Save display settings')
            check('viewer: display settings save disabled', btn.count() > 0 and btn.first.is_disabled())
            ctx2.close()
        except Exception as e:
            check('viewer gating section', False, str(e)[:250])

        browser.close()

    info('page errors', f'{len(PAGE_ERRORS)}' + (f' first: {PAGE_ERRORS[0][:160]}' if PAGE_ERRORS else ''))
    cleanup()
    print(f'\nRESULT: {len(PASS)} PASS, {len(FAIL)} FAIL, {len(INFO)} INFO', flush=True)
    for name, detail in FAIL:
        print(f'  FAIL {name} :: {detail}', flush=True)
    return 1 if FAIL else 0


if __name__ == '__main__':
    raise SystemExit(main())
