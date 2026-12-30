#!/usr/bin/env python3
"""Mirror every worship background image into Supabase Storage bucket
`worship-backgrounds`, then point the DB row at the storage URLs.

- Downloads image_url (full) + thumbnail_url from Wikimedia/NASA CDNs
- Uploads to storage at <category>/<id>.<ext> and <category>/<id>-thumb.<ext>
- PATCHes projection.worship_backgrounds image_url/thumbnail_url to the
  public storage URLs (attribution/licence metadata stays untouched)
- Resumable + idempotent: objects already in the bucket are skipped,
  DB rows already pointing at storage are skipped.
- Concurrent (6 workers), polite UA, retry/backoff on 429/503.

Usage:  python3 scripts/mirror_backgrounds_to_storage.py [--limit N]
Env:    reads NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY from .env.local
"""
import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUCKET = "worship-backgrounds"
UA = "ChurchProjection/1.0 (backgrounds mirror; worship lyric backgrounds)"
WORKERS = 4


def load_env():
    env = {}
    for line in (ROOT / ".env.local").read_text().splitlines():
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


def http_get_bytes(url):
    """Download with polite retries on 429/503."""
    time.sleep(0.8)  # polite spacing: shared sandbox IP gets Wikimedia 429s otherwise
    delay = 6
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read(), (r.headers.get("Content-Type") or "image/jpeg").split(";")[0]
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or attempt == 5:
                raise
            wait = e.headers.get("Retry-After")
            wait = min(int(wait), 45) if wait and wait.isdigit() else delay
            time.sleep(wait)
            delay *= 2


def head_ok(url):
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status == 200
    except Exception:
        return False


def derive_thumb1920(url):
    """upload.wikimedia.org originals get 429'd from this shared IP, while
    thumb.wikimedia.org serves fine. Derive the 1920px thumbor URL for
    Commons originals (same pixels: the loader only stored originals
    that were <=1920px wide, where thumburl == url)."""
    try:
        p = urllib.parse.urlparse(url or "")
    except Exception:
        return None
    if p.netloc != "upload.wikimedia.org":
        return None
    m = re.match(r"^(/wikipedia/commons/[^/]+/[^/]+/[^/]+)$", p.path)
    if not m:
        return None
    fname = p.path.rsplit("/", 1)[-1]
    return f"https://thumb.wikimedia.org{m.group(1).replace('/commons/', '/commons/thumb/', 1)}/1920px-{fname}"


class Mirror:
    def __init__(self, sb_url, key):
        self.sb_url = sb_url.rstrip("/")
        self.key = key
        self.storage_root = f"{self.sb_url}/storage/v1"
        self.public_root = f"{self.storage_root}/object/public/{BUCKET}"
        self.h_service = {
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "User-Agent": UA,
        }

    def ensure_bucket(self):
        body = json.dumps({"id": BUCKET, "name": BUCKET, "public": True}).encode()
        req = urllib.request.Request(
            f"{self.storage_root}/bucket", data=body, method="POST",
            headers={**self.h_service, "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                print(f"bucket created: HTTP {r.status}")
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf-8", "replace")
            if "already exists" in msg or e.code == 400:
                print("bucket already exists — reusing it")
            else:
                raise

    def public_url(self, path):
        return f"{self.public_root}/{urllib.parse.quote(path, safe='/')}"

    def upload(self, path, data, content_type):
        url = f"{self.storage_root}/object/{BUCKET}/{urllib.parse.quote(path, safe='/')}"
        delay = 10
        for attempt in range(5):
            try:
                req = urllib.request.Request(
                    url, data=data, method="POST",
                    headers={**self.h_service, "Content-Type": content_type, "x-upsert": "true"},
                )
                with urllib.request.urlopen(req, timeout=180) as r:
                    if r.status in (200, 201):
                        return
                    raise RuntimeError(f"upload HTTP {r.status}")
            except urllib.error.HTTPError as e:
                if e.code not in (429, 503) or attempt == 3:
                    raise
                time.sleep(delay)
                delay *= 2

    def patch_row(self, row_id, image_url, thumb_url):
        body = json.dumps({"image_url": image_url, "thumbnail_url": thumb_url}).encode()
        req = urllib.request.Request(
            f"{self.sb_url}/rest/v1/worship_backgrounds?id=eq.{row_id}",
            data=body, method="PATCH",
            headers={
                "apikey": self.key,
                "Authorization": f"Bearer {self.key}",
                "Content-Profile": "projection",
                "Content-Type": "application/json",
                "Prefer": "return=minimal",
                "User-Agent": UA,
            },
        )
        with urllib.request.urlopen(req, timeout=60) as r:
            assert r.status in (200, 204), r.status

    def mirror_one(self, row):
        category, rid = row["category"], row["id"]
        ext_m = re.search(r"\.(jpe?g|png)(?:\?|$)", row["image_url"] or "", re.I)
        ext = (ext_m.group(1).lower() if ext_m else "jpg").replace("jpeg", "jpg")
        full_path = f"{category}/{rid}.{ext}"
        thumb_path = f"{category}/{rid}-thumb.{ext}"
        full_public = self.public_url(full_path)
        thumb_public = self.public_url(thumb_path)

        if self.sb_url in (row.get("image_url") or "") and self.sb_url in (row.get("thumbnail_url") or ""):
            return ("skip", row)

        # full image (prefer thumbor URL: upload.wikimedia.org 429s this IP)
        full_src = derive_thumb1920(row["image_url"]) or row["image_url"]
        if not head_ok(full_public):
            data, ctype = http_get_bytes(full_src)
            if not data:
                raise RuntimeError("empty download (full)")
            self.upload(full_path, data, ctype if ctype.startswith("image/") else "image/jpeg")
        # thumbnail (fall back to full-size object if the row has no thumbnail)
        thumb_src = row.get("thumbnail_url") or row["image_url"]
        if thumb_src == row["image_url"]:
            thumb_public = full_public
        elif not head_ok(thumb_public):
            tdata, tctype = http_get_bytes(thumb_src)
            if not tdata:
                raise RuntimeError("empty download (thumb)")
            self.upload(thumb_path, tdata, tctype if tctype.startswith("image/") else "image/jpeg")

        self.patch_row(rid, full_public, thumb_public)
        return ("done", row)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=None)
    args = ap.parse_args()

    env = load_env()
    sb_url = env.get("NEXT_PUBLIC_SUPABASE_URL", "").rstrip("/")
    key = env.get("SUPABASE_SECRET_KEY") or env.get("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "")
    m = Mirror(sb_url, key)
    m.ensure_bucket()

    req = urllib.request.Request(
        f"{sb_url}/rest/v1/worship_backgrounds?select=id,category,title,image_url,thumbnail_url"
        f"&is_active=eq.true&order=category.asc,sort_order.asc&limit=3000",
        headers={**m.h_service, "Accept-Profile": "projection"},
    )
    rows = json.load(urllib.request.urlopen(req, timeout=60))
    if args.limit:
        rows = rows[: args.limit]
    print(f"rows to mirror: {len(rows)} (bucket: {BUCKET}, workers: {WORKERS})")

    done = skipped = 0
    failures = []
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futs = {pool.submit(m.mirror_one, r): r for r in rows}
        for i, fut in enumerate(as_completed(futs), 1):
            row = futs[fut]
            try:
                status, _ = fut.result()
                if status == "skip":
                    skipped += 1
                else:
                    done += 1
            except Exception as e:
                failures.append((row["category"], row["id"], str(e)[:120]))
                print(f"  FAIL [{row['category']}] {row['id'][:8]}: {e}")
            if i % 10 == 0 or i == len(rows):
                print(f"  progress {i}/{len(rows)}  done={done} skipped={skipped} failed={len(failures)}")

    print(f"\nMIRROR DONE: mirrored={done} already-in-storage={skipped} failed={len(failures)}")
    for f in failures:
        print(f"  FAILED {f}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
