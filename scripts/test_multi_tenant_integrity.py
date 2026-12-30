#!/usr/bin/env python3
"""
Multi-tenant integrity test for Church Projection.

Creates throwaway churches + users in the `projection` schema, then attacks
them from the wrong tenants / wrong roles / anon and asserts Row-Level
Security blocks everything. All test data is deleted afterwards.

Requires: the Next.js dev server running locally (for /api/tenants +
/api/invitations/accept), and .env.local with the Supabase keys.

Usage:  python3 scripts/test_multi_tenant_integrity.py
Exit code 0 = all checks passed, 1 = at least one failure.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
import urllib.request as urlreq

LOCAL = "http://127.0.0.1:3000"
PASSWORD = "TestPass123!"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_env():
    env = {}
    for line in open(os.path.join(ROOT, ".env.local"), encoding="utf-8"):
        line = line.strip()
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


ENV = load_env()
BASE = ENV["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
PUB = ENV["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]
SECRET = ENV["SUPABASE_SECRET_KEY"]
REST = f"{BASE}/rest/v1"

RESULTS = []


def check(name, condition, detail=""):
    status = "PASS" if condition else "FAIL"
    RESULTS.append((name, bool(condition), detail))
    suffix = f" — {detail}" if detail else ""
    print(f"[{status}] {name}{suffix}", flush=True)


def raw_req(method, url, headers=None, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    r = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw.strip() else {}), dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            parsed = json.loads(raw) if raw.strip() else {}
        except Exception:
            parsed = {"raw": raw[:200]}
        return e.code, parsed, dict(e.headers or {})


def signup(email):
    # Public Auth signup is disabled on this project (hardening) — create the
    # throwaway test user via the Admin API (email pre-confirmed), then sign in.
    status, body, _ = raw_req(
        "POST",
        f"{BASE}/auth/v1/admin/users",
        {"apikey": SECRET, "Authorization": f"Bearer {SECRET}", "Content-Type": "application/json"},
        {"email": email, "password": PASSWORD, "email_confirm": True,
         "user_metadata": {"app_type": "church_projection", "role": "admin"}},
    )
    assert status in (200, 201) and body.get("id"), f"signup failed for {email}: {status} {body}"
    status, body, _ = raw_req(
        "POST",
        f"{BASE}/auth/v1/token?grant_type=password",
        {"apikey": PUB, "Content-Type": "application/json"},
        {"email": email, "password": PASSWORD},
    )
    assert status == 200 and body.get("access_token"), f"signin failed for {email}: {status} {body}"
    return body["access_token"], body["user"]["id"]


def make_tenant(token, name):
    status, body, _ = raw_req(
        "POST",
        f"{LOCAL}/api/tenants",
        {"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        {"name": name, "timezone": "Africa/Kampala", "defaultLanguage": "lug", "secondaryLanguage": "eng"},
    )
    assert status == 201, f"tenant create failed: {status} {body}"
    return body["tenant"]


def rest(token, method, path, body=None, prefer="return=representation"):
    auth = token if token else PUB
    headers = {
        "apikey": PUB,
        "Authorization": f"Bearer {auth}",
        "Accept-Profile": "projection",
        "Content-Profile": "projection",
        "Prefer": prefer,
    }
    if body is not None:
        headers["Content-Type"] = "application/json"
    status, parsed, _ = raw_req(method, f"{REST}{path}", headers, body)
    return status, parsed


def admin_rest(method, path, body=None):
    headers = {
        "apikey": SECRET,
        "Authorization": f"Bearer {SECRET}",
        "Accept-Profile": "projection",
        "Content-Profile": "projection",
        "Content-Type": "application/json",
        "Prefer": "return=representation",
    }
    status, parsed, _ = raw_req(method, f"{REST}{path}", headers, body)
    return status, parsed


def invite_and_accept(tenant_id, owner_id, email, role):
    # Invitation tokens are hashed at rest now: store only SHA-256(token),
    # present the plaintext token to the accept endpoint (as the /join link does).
    import hashlib, secrets as _secrets
    plain_token = _secrets.token_urlsafe(32)
    status, rows = admin_rest(
        "POST",
        "/invitations",
        {"tenant_id": tenant_id, "email": email, "role": role, "invited_by": owner_id,
         "token_hash": hashlib.sha256(plain_token.encode()).hexdigest()},
    )
    assert status == 201 and rows and rows[0].get("token_hash"), f"invite create failed: {status} {rows}"
    token_value, user_id = signup(email)
    status, body, _ = raw_req(
        "POST",
        f"{LOCAL}/api/invitations/accept",
        {"Authorization": f"Bearer {token_value}", "Content-Type": "application/json"},
        {"token": plain_token},
    )
    assert status == 200, f"invite accept failed: {status} {body}"
    return token_value, user_id


def denied(status):
    return status in (401, 403)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    ts = int(time.time())
    user_ids = []
    tenant_ids = []

    tok_a = tok_b = tok_c = tok_d = None
    try:
        # ---------- Setup: two churches, four users ----------
        tok_a, uid_a = signup(f"integrity-a-{ts}@example.com")
        tok_b, uid_b = signup(f"integrity-b-{ts}@example.com")
        user_ids += [uid_a, uid_b]

        tenant_a = make_tenant(tok_a, f"Integrity Church A {ts}")
        tenant_b = make_tenant(tok_b, f"Integrity Church B {ts}")
        tenant_ids += [tenant_a["id"], tenant_b["id"]]
        id_a, id_b = tenant_a["id"], tenant_b["id"]
        print(f"Setup: A=/{tenant_a['slug']}  B=/{tenant_b['slug']}", flush=True)

        # C joins B as viewer; D joins A as operator.
        tok_c, uid_c = invite_and_accept(id_b, uid_b, f"integrity-c-{ts}@example.com", "viewer")
        tok_d, uid_d = invite_and_accept(id_a, uid_a, f"integrity-d-{ts}@example.com", "operator")
        user_ids += [uid_c, uid_d]

        # Seed one song + one custom verse in A, one song in B.
        s, rows = rest(tok_a, "POST", "/songs", {"tenant_id": id_a, "title": "A Secret Song", "lyrics": "A-line"})
        assert s == 201, f"A song insert failed: {s} {rows}"
        song_a = rows[0]
        s, rows = rest(tok_b, "POST", "/songs", {"tenant_id": id_b, "title": "B Secret Song", "lyrics": "B-line"})
        assert s == 201, f"B song insert failed: {s} {rows}"
        song_b = rows[0]
        s, rows = rest(tok_a, "POST", "/bible_verses", {
            "tenant_id": id_a, "book": "TestA", "chapter": 1, "verse": 1,
            "reference": "TestA 1:1", "luganda": "Ebigambo bya A byokka", "english": "A only words",
        })
        assert s == 201, f"A verse insert failed: {s} {rows}"

        s, displays_b = rest(tok_b, "GET", f"/displays?tenant_id=eq.{id_b}&is_default=eq.true")
        disp_b = displays_b[0]["id"]
        s, states_b = rest(tok_b, "GET", f"/projection_states?tenant_id=eq.{id_b}")
        state_b_orig_mode = states_b[0]["mode"] if states_b else None

        # ---------- Cross-tenant read isolation ----------
        s, rows = rest(tok_a, "GET", f"/songs?tenant_id=eq.{id_a}&select=title")
        check("A reads own songs", s == 200 and any(r.get("title") == "A Secret Song" for r in rows), f"status={s}")

        s, rows = rest(tok_a, "GET", f"/songs?tenant_id=eq.{id_b}")
        check("A cannot read B songs", s == 200 and rows == [], f"status={s} rows={len(rows) if isinstance(rows, list) else rows}")

        s, rows = rest(tok_b, "GET", f"/songs?tenant_id=eq.{id_a}")
        check("B cannot read A songs", s == 200 and rows == [], f"status={s} rows={len(rows) if isinstance(rows, list) else rows}")

        s, rows = rest(tok_a, "GET", f"/tenants?id=eq.{id_b}")
        check("A cannot read B tenant row", s == 200 and rows == [])

        s, rows = rest(tok_a, "GET", f"/tenant_members?tenant_id=eq.{id_b}")
        check("A cannot read B members", s == 200 and rows == [])

        s, rows = rest(tok_b, "GET", f"/bible_verses?or=(tenant_id.is.null,tenant_id.eq.{id_a})&select=reference")
        refs = [r.get("reference") for r in rows] if isinstance(rows, list) else []
        check("B cannot see A's custom verse (global library still visible)",
              s == 200 and "TestA 1:1" not in refs and "Yokana 3:16" in refs, f"status={s} refs={refs[:4]}...")

        # ---------- Cross-tenant write attacks ----------
        s, rows = rest(tok_a, "POST", "/songs", {"tenant_id": id_b, "title": "Injected Song", "lyrics": "x"})
        check("A cannot insert song into B", denied(s), f"status={s} {str(rows)[:160]}")

        s, rows = rest(tok_a, "PATCH", f"/songs?id=eq.{song_b['id']}", {"title": "HACKED"})
        s2, verify = rest(tok_b, "GET", f"/songs?id=eq.{song_b['id']}&select=title")
        check("A cannot update B song", rows == [] and verify and verify[0].get("title") == "B Secret Song",
              f"patch_status={s} patched={rows} title_after={verify[0].get('title') if verify else None}")

        s, rows = rest(tok_a, "DELETE", f"/songs?id=eq.{song_b['id']}")
        s2, verify = rest(tok_b, "GET", f"/songs?id=eq.{song_b['id']}&select=title")
        check("A cannot delete B song", rows == [] and len(verify) == 1, f"delete_status={s} deleted={rows}")

        s, rows = rest(tok_a, "POST", "/projection_states", {
            "tenant_id": id_b, "display_id": disp_b, "mode": "scripture",
            "payload": {"reference": "HACKED 1:1"},
        })
        check("A cannot create projection state for B", denied(s), f"status={s} {str(rows)[:160]}")

        s, rows = rest(tok_a, "PATCH", f"/projection_states?tenant_id=eq.{id_b}", {"mode": "blank", "payload": {}})
        s2, verify = rest(tok_b, "GET", f"/projection_states?tenant_id=eq.{id_b}&select=mode")
        check("A cannot hijack B projector screen",
              rows == [] and verify and verify[0].get("mode") == state_b_orig_mode,
              f"patch_status={s} mode_after={verify[0].get('mode') if verify else None}")

        s, rows = rest(tok_a, "PATCH", f"/tenants?id=eq.{id_b}", {"name": "HACKED CHURCH"})
        s2, verify = rest(tok_b, "GET", f"/tenants?id=eq.{id_b}&select=name")
        check("A cannot rename B church", rows == [] and verify and verify[0].get("name") == tenant_b["name"],
              f"patch_status={s}")

        s, rows = rest(tok_a, "PATCH", f"/tenant_members?tenant_id=eq.{id_b}&user_id=eq.{uid_c}", {"role": "owner"})
        s2, verify = rest(tok_b, "GET", f"/tenant_members?tenant_id=eq.{id_b}&user_id=eq.{uid_c}&select=role")
        check("A cannot escalate C's role in B",
              rows == [] and verify and verify[0].get("role") == "viewer", f"patch_status={s}")

        s, rows = rest(tok_a, "POST", "/bible_verses", {
            "tenant_id": id_b, "book": "TestB", "chapter": 1, "verse": 1,
            "reference": "TestB 1:1", "luganda": "hack", "english": "hack",
        })
        check("A cannot insert verse into B", denied(s), f"status={s}")

        s, rows = rest(tok_a, "POST", "/transcripts", {"tenant_id": id_b, "luganda_text": "hack", "language": "lug"})
        check("A cannot insert transcript into B", denied(s), f"status={s}")

        # ---------- Role checks inside a tenant ----------
        s, rows = rest(tok_c, "GET", f"/songs?tenant_id=eq.{id_b}&select=title")
        check("Viewer C can read B songs", s == 200 and any(r.get("title") == "B Secret Song" for r in rows), f"status={s}")

        s, rows = rest(tok_c, "GET", f"/projection_states?tenant_id=eq.{id_b}&select=mode")
        check("Viewer C can read B screen state (display use)", s == 200 and len(rows) >= 1, f"status={s}")

        s, rows = rest(tok_c, "POST", "/songs", {"tenant_id": id_b, "title": "Viewer Song", "lyrics": "x"})
        check("Viewer C cannot insert song", denied(s), f"status={s} {str(rows)[:140]}")

        s, rows = rest(tok_c, "PATCH", f"/projection_states?tenant_id=eq.{id_b}", {"mode": "blank", "payload": {}})
        s2, verify = rest(tok_b, "GET", f"/projection_states?tenant_id=eq.{id_b}&select=mode")
        check("Viewer C cannot change B screen",
              rows == [] and verify and verify[0].get("mode") == state_b_orig_mode, f"patch={rows}")

        s, rows = rest(tok_d, "POST", "/songs", {"tenant_id": id_a, "title": "Operator Song", "lyrics": "op-line"})
        check("Operator D can insert song into own church A", s == 201, f"status={s}")

        s, rows = rest(tok_d, "POST", "/songs", {"tenant_id": id_b, "title": "Operator Hack", "lyrics": "x"})
        check("Operator D cannot insert into B", denied(s), f"status={s}")

        s, rows = rest(tok_d, "GET", f"/songs?tenant_id=eq.{id_b}")
        check("Operator D cannot read B songs", s == 200 and rows == [], f"status={s}")

        # ---------- Subscriptions ----------
        s, rows = rest(tok_b, "GET", f"/subscriptions?tenant_id=eq.{id_b}")
        check("B owner reads own subscription", s == 200 and len(rows) == 1 and rows[0].get("plan") == "free", f"status={s}")
        s, rows = rest(tok_a, "GET", f"/subscriptions?tenant_id=eq.{id_b}")
        check("A cannot read B subscription", s == 200 and rows == [], f"status={s}")

        # ---------- Anonymous access ----------
        s, rows = rest(None, "GET", f"/songs?tenant_id=eq.{id_a}")
        check("Anon cannot read tenant songs", denied(s), f"status={s} {str(rows)[:140]}")

        s, rows = rest(None, "GET", "/tenants?select=name")
        check("Anon cannot read tenants", denied(s), f"status={s}")

        s, rows = rest(None, "POST", "/songs", {"tenant_id": id_a, "title": "Anon Song", "lyrics": "x"})
        check("Anon cannot insert song", denied(s), f"status={s}")

        s, rows = rest(None, "GET", "/bible_texts?select=reference,text&book_id=eq.43&chapter=eq.3&verse=eq.16")
        check("Anon can read public Bible library (4 versions of John 3:16)",
              s == 200 and isinstance(rows, list) and len(rows) == 4, f"status={s} rows={len(rows) if isinstance(rows, list) else rows}")

        # ---------- Web route guard ----------
        opener = urlreq.build_opener(NoRedirect)
        try:
            with opener.open(f"{LOCAL}/{tenant_b['slug']}", timeout=30) as resp:
                code, loc = resp.status, resp.headers.get("Location", "")
        except urllib.error.HTTPError as e:
            code, loc = e.code, e.headers.get("Location", "") if e.headers else ""
        check("Unauthenticated web visit to a church redirects to login",
              code in (301, 302, 303, 307, 308) and "/login" in loc, f"status={code} location={loc}")

    except Exception as e:
        check(f"SETUP/SCRIPT ERROR: {e}", False)
        import traceback; traceback.print_exc()

    finally:
        # Cleanup: delete test tenants (cascade) + auth users.
        for tid in tenant_ids:
            if tid:
                admin_rest("DELETE", f"/tenants?id=eq.{tid}")
        for uid in user_ids:
            raw_req("DELETE", f"{BASE}/auth/v1/admin/users/{uid}",
                    {"apikey": SECRET, "Authorization": f"Bearer {SECRET}"})
        print("Cleanup: test tenants + users deleted.", flush=True)

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    failed = [(n, d) for n, ok, d in RESULTS if not ok]
    print(f"\nSUMMARY: {passed} passed, {len(failed)} failed, {len(RESULTS)} total")
    for n, d in failed:
        print(f"  FAILED: {n} {d}")
    print("MULTI-TENANT INTEGRITY:", "PASS ✅" if not failed else "FAIL ❌")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
