#!/usr/bin/env python3
"""Harvest openly-licensed worship lyric backgrounds into projection.worship_backgrounds.

Source: Wikimedia Commons API (no key needed). Filters are deliberately strict
for projector use + licence safety:
  - landscape only: width >= 1280, height >= 720, aspect >= 1.4
  - JPEG/PNG bitmaps only
  - licences: CC0, Public domain, CC BY / CC BY-SA (no NC/ND) — attribution text is
    stored per row and shown on the Display screen when a background is used
Image URLs stored are Wikimedia's own 1920px thumbnails (fast CDN resizing);
thumbnail_url is the derived 500px variant for the picker grid.

Usage:  python3 scripts/load_worship_backgrounds.py
Env:    reads NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY from .env.local
Idempotent: upserts on (source, source_id) — safe to re-run.
"""
import html
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

QUERIES = [
    ("worship", "church worship service congregation"),
    ("worship", "church choir singing"),
    ("church-light", "sunlight church window"),
    ("church-light", "light rays church"),
    ("stained-glass", "stained glass cathedral window"),
    ("scripture", "bible pages"),
    ("scripture", "bible book"),
    ("cross", "cross sunset"),
    ("cross", "cross sky"),
    ("holy-spirit", "white dove flying"),
    ("holy-spirit", "dove sky clouds"),
    ("sunrise", "sunrise mountains golden"),
    ("sunrise", "sunrise mountains"),
    ("nature", "sunbeams forest sunlight"),
    ("nature", "mountain sunrise mist valley"),
    ("ocean", "sunset beach ocean"),
    ("ocean", "ocean waves"),
    ("prayer", "prayer hands"),
    ("prayer", "candles church"),
    ("cathedral", "cathedral nave interior"),
    ("sky", "golden clouds sunset sky"),
    ("biblical-lands", "Jerusalem old city golden hour"),
    ("biblical-lands", "Galilee sea Israel landscape"),
    ("hands", "raised hands worship concert silhouette"),
    ("hands", "praying hands sunlight"),
]

JUNK_TITLES = ("book cover", "ferris wheel", "roller coaster", "theme park")

MAX_PER_CATEGORY = 15
MIN_WIDTH, MIN_HEIGHT, MIN_RATIO = 1280, 720, 1.4
PAGES_PER_QUERY = 2  # 50 results/page


def load_env():
    env = {}
    for line in (ROOT / ".env.local").read_text().splitlines():
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


def api_get(url):
    # Polite retries: Commons throttles bursty/shared IPs with 429s.
    delay = 20
    for attempt in range(4):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "ChurchProjection/1.0 (worship backgrounds loader)"}
            )
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or attempt == 3:
                raise
            retry_after = e.headers.get("Retry-After")
            wait = int(retry_after) if retry_after and retry_after.isdigit() else delay
            print(f"  ! HTTP {e.code} — backing off {wait}s (attempt {attempt + 1}/4)")
            time.sleep(wait)
            delay *= 2


def license_allowed(lic):
    if not lic:
        return False
    lic = lic.strip()
    if lic.startswith("CC0") or lic == "Public domain":
        return True
    # "CC BY 4.0" and "CC BY-SA 4.0" yes (attribution stored + shown on screen);
    # "CC BY-NC/-ND ..." no (space+digit required after BY or BY-SA)
    return bool(re.match(r"CC BY(-SA)? \d", lic))


def clean_html(value, limit=140):
    if not value:
        return ""
    text = re.sub(r"<[^>]+>", " ", value)
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()[:limit]


def fetch_category(category, query):
    accepted = []
    for page in range(PAGES_PER_QUERY):
        params = {
            "action": "query",
            "generator": "search",
            "gsrsearch": query + " filetype:bitmap",
            "gsrnamespace": 6,
            "gsrlimit": 50,
            "gsroffset": page * 50,
            "prop": "imageinfo",
            "iiprop": "url|size|extmetadata|mime",
            "iiurlwidth": 1920,
            "format": "json",
            "formatversion": 2,
        }
        url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params)
        try:
            data = api_get(url)
        except Exception as e:  # keep harvesting other categories
            print(f"  ! {category} page {page + 1} failed: {e}")
            break
        time.sleep(1.2)
        for item in data.get("query", {}).get("pages", []):
            infos = item.get("imageinfo") or []
            if not infos:
                continue
            ii = infos[0]
            width, height = ii.get("width") or 0, ii.get("height") or 0
            if width < MIN_WIDTH or height < MIN_HEIGHT or not height or width / height < MIN_RATIO:
                continue
            if ii.get("mime") not in ("image/jpeg", "image/png"):
                continue
            title_l = (item.get("title") or "").lower()
            if any(bad in title_l for bad in JUNK_TITLES):
                continue
            em = ii.get("extmetadata", {})
            lic = clean_html((em.get("LicenseShortName") or {}).get("value"), 40)
            if not license_allowed(lic):
                continue
            thumb1920 = ii.get("thumburl") or ii.get("url") or ""
            if not thumb1920:
                continue
            thumb640 = re.sub(r"/\d+px-", "/500px-", thumb1920, count=1)  # 500px: whitelisted thumbor width
            author = clean_html((em.get("Artist") or {}).get("value"), 120)
            title = (item.get("title") or "").removeprefix("File:").replace("_", " ").strip()
            tags = [category] + [w for w in re.findall(r"[a-z]{4,}", query.lower()) if w != category][:6]
            accepted.append(
                {
                    "title": title[:180] or "Worship background",
                    "category": category,
                    "source": "wikimedia",
                    "source_page_url": ii.get("descriptionurl"),
                    "source_id": item.get("title"),
                    "image_url": thumb1920,
                    "thumbnail_url": thumb640,
                    "license": lic,
                    "license_url": (em.get("LicenseUrl") or {}).get("value"),
                    "attribution": f"{author} · {lic} · Wikimedia Commons" if author else f"{lic} · Wikimedia Commons",
                    "author": author or None,
                    "width": width,
                    "height": height,
                    "tags": sorted(set(tags)),
                    "is_active": True,
                }
            )
            if len(accepted) >= MAX_PER_CATEGORY:
                return accepted
    return accepted


NASA_QUERIES = [
    ("sky", "sunrise earth space"),
    ("sky", "milky way galaxy stars night sky"),
    ("creation", "nebula galaxy stars"),
    ("nature", "earth clouds ocean from space"),
    ("sky", "aurora borealis night sky"),
    ("sunrise", "earth horizon sunrise orbit"),
    ("creation", "pillars of creation nebula"),
]
NASA_PER_QUERY = 12


def fetch_nasa(category, query):
    """NASA Image Library: US-government works, public domain. Stunning
    creation/sky backgrounds (sunrises over Earth, nebulae, aurora)."""
    params = urllib.parse.urlencode({"q": query, "media_type": "image", "page_size": 25})
    try:
        data = api_get(f"https://images-api.nasa.gov/search?{params}")
    except Exception as e:
        print(f"  ! nasa {category}/{query} failed: {e}")
        return []
    rows = []
    for item in data.get("collection", {}).get("items", []):
        meta = (item.get("data") or [{}])[0]
        nasa_id = meta.get("nasa_id")
        title = (meta.get("title") or "").strip()
        if not nasa_id or any(w in title.lower() for w in ("portrait", "crew portrait")):
            continue
        try:
            files = api_get(item.get("href", ""))
        except Exception:
            continue
        jpgs = [f for f in files if isinstance(f, str) and f.lower().endswith(".jpg")]
        pick = None
        for suffix in ("~large.jpg", "~medium.jpg", "~orig.jpg"):
            pick = next((f for f in jpgs if f.lower().endswith(suffix)), None)
            if pick:
                break
        if not pick:
            pick = next((f for f in jpgs if "~thumb" not in f), None)
        if not pick:
            continue
        thumb = pick.replace("~large.jpg", "~small.jpg").replace("~medium.jpg", "~small.jpg")
        tags = [category] + [w for w in re.findall(r"[a-z]{4,}", query.lower()) if w != category][:5]
        rows.append(
            {
                "title": title[:180] or "Creation background",
                "category": category,
                "source": "nasa",
                "source_page_url": f"https://images.nasa.gov/details/{nasa_id}",
                "source_id": nasa_id,
                "image_url": pick,
                "thumbnail_url": thumb,
                "license": "Public domain (NASA)",
                "license_url": "https://www.nasa.gov/image-article/",
                "attribution": "NASA · Public domain",
                "author": "NASA",
                "width": None,
                "height": None,
                "tags": sorted(set(tags)),
                "is_active": True,
            }
        )
        if len(rows) >= NASA_PER_QUERY:
            break
    time.sleep(0.5)
    return rows


def upsert_batch(sb_url, key, rows):
    url = f"{sb_url.rstrip('/')}/rest/v1/worship_backgrounds?on_conflict=source,source_id"
    req = urllib.request.Request(
        url,
        data=json.dumps(rows).encode(),
        method="POST",
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Content-Profile": "projection",
            "Prefer": "resolution=merge-duplicates,return=minimal",
        },
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        if r.status not in (200, 201, 204):
            raise RuntimeError(f"upsert failed: HTTP {r.status}")


def main():
    env = load_env()
    sb_url = env.get("NEXT_PUBLIC_SUPABASE_URL", "")
    key = env.get("SUPABASE_SECRET_KEY") or env.get("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "")
    if not sb_url or not key:
        raise SystemExit("Missing Supabase URL/key in .env.local")

    all_rows, seen = [], set()
    for category, query in QUERIES:
        rows = fetch_category(category, query)
        fresh = []
        for row in rows:
            key_id = (row["source"], row["source_id"])
            if key_id in seen:
                continue
            seen.add(key_id)
            fresh.append(row)
        for row in fresh:
            row["sort_order"] = len(all_rows)
            all_rows.append(row)
        print(f"{category}: kept {len(fresh)}")

    for category, query in NASA_QUERIES:
        rows = fetch_nasa(category, query)
        fresh = []
        for row in rows:
            key_id = (row["source"], row["source_id"])
            if key_id in seen:
                continue
            seen.add(key_id)
            fresh.append(row)
        for row in fresh:
            row["sort_order"] = len(all_rows)
            all_rows.append(row)
        print(f"nasa/{category} ({query}): kept {len(fresh)}")

    print(f"\nTotal to upsert: {len(all_rows)}")
    for i in range(0, len(all_rows), 40):
        upsert_batch(sb_url, key, all_rows[i : i + 40])
        print(f"  upserted batch {i // 40 + 1} ({min(i + 40, len(all_rows))}/{len(all_rows)})")
    print("WORSHIP BACKGROUNDS LOAD: DONE")


if __name__ == "__main__":
    main()
