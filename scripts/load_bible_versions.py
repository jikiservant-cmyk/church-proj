#!/usr/bin/env python3
"""
Load openly-licensed Bible translation texts into Supabase (projection schema).

Sources (whole-translation downloads, not chapter scraping):
  - Luganda (Bayibuli Entukuvu / OLCB, CC BY-SA 4.0, Biblica via eBible.org):
      https://github.com/apravint/bible-texts/releases/download/v1/lug.json.gz
    (reformatted from https://ebible.org/lug/ — see the `credit` field in the file)
  - World English Bible (public domain), King James Version (public domain),
    American Standard Version 1901 (public domain) — whole-translation JSON
    downloads from Bolls.life, per their API docs:
      https://bolls.life/static/translations/<CODE>.json
      https://bolls.life/get-books/WEB/   (English book names)

Texts land in projection.bible_texts, keyed by
(translation_id, book_id, chapter, verse) — re-running is idempotent (upsert).
Only the 66-book Protestant canon is loaded (apocrypha book ids > 66 skipped).

Usage:
  python3 scripts/load_bible_versions.py [--only lug-olcb,eng-web] [--batch-size 750]
Reads NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY from .env.local.
Downloads are cached under /tmp/church-bible-cache (override with BIBLE_CACHE_DIR).
"""
import argparse
import gzip
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

LUG_URL = "https://github.com/apravint/bible-texts/releases/download/v1/lug.json.gz"
BOLLS = "https://bolls.life/static/translations/{code}.json"
BOLLS_BOOKS_URL = "https://bolls.life/get-books/WEB/"

VERSIONS = {
    "lug-olcb": {"kind": "luganda", "file": "lug.json.gz"},
    "eng-web": {"kind": "bolls", "code": "WEB", "file": "WEB.json"},
    "eng-kjv": {"kind": "bolls", "code": "KJV", "file": "KJV.json"},
    "eng-asv": {"kind": "bolls", "code": "ASV", "file": "ASV.json"},
}

FALLBACK_BOOK_NAMES_EN = [
    "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua", "Judges", "Ruth",
    "1 Samuel", "2 Samuel", "1 Kings", "2 Kings", "1 Chronicles", "2 Chronicles", "Ezra",
    "Nehemiah", "Esther", "Job", "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon",
    "Isaiah", "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel", "Amos",
    "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai", "Zechariah",
    "Malachi", "Matthew", "Mark", "Luke", "John", "Acts", "Romans", "1 Corinthians",
    "2 Corinthians", "Galatians", "Ephesians", "Philippians", "Colossians",
    "1 Thessalonians", "2 Thessalonians", "1 Timothy", "2 Timothy", "Titus", "Philemon",
    "Hebrews", "James", "1 Peter", "2 Peter", "1 John", "2 John", "3 John", "Jude",
    "Revelation",
]

CACHE_DIR = os.environ.get("BIBLE_CACHE_DIR", "/tmp/church-bible-cache")


def log(*args):
    print(*args, flush=True)


def load_env_local(path):
    env = {}
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def download(url, filename):
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = os.path.join(CACHE_DIR, filename)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        log(f"  cached: {filename} ({os.path.getsize(path)} bytes)")
        return path
    log(f"  downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "church-projection-bible-loader/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp, open(path + ".tmp", "wb") as out:
        while True:
            chunk = resp.read(1024 * 256)
            if not chunk:
                break
            out.write(chunk)
    os.replace(path + ".tmp", path)
    return path


def clean_text(text):
    if text is None:
        return ""
    t = str(text)
    t = re.sub(r"<S>\d+</S>", "", t)          # Strong's numbers in Bolls KJV/ASV
    t = re.sub(r"<[^>]+>", " ", t)            # any other markup tags
    t = html.unescape(t)
    t = re.sub(r"\s+", " ", t).strip()
    return t


class Rest:
    def __init__(self, base_url, secret):
        self.base = base_url.rstrip("/") + "/rest/v1"
        self.secret = secret

    def request(self, method, path, body=None, extra_headers=None, retries=3):
        url = self.base + path
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "apikey": self.secret,
            "Authorization": f"Bearer {self.secret}",
            "Accept-Profile": "projection",
            "Content-Profile": "projection",
            "Content-Type": "application/json",
            "User-Agent": "church-projection-bible-loader/1.0",
        }
        if extra_headers:
            headers.update(extra_headers)
        last_err = None
        for attempt in range(retries):
            req = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=120) as resp:
                    raw = resp.read().decode("utf-8")
                    return resp.status, (json.loads(raw) if raw.strip() else {})
            except urllib.error.HTTPError as e:
                raw = e.read().decode("utf-8", "replace")
                last_err = f"HTTP {e.code}: {raw[:400]}"
                if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                    time.sleep(2 ** attempt * 2)
                    continue
                break
            except (urllib.error.URLError, TimeoutError) as e:
                last_err = str(e)
                if attempt < retries - 1:
                    time.sleep(2 ** attempt * 2)
                    continue
                break
        raise RuntimeError(last_err or "request failed")

    def upsert(self, table, rows, on_conflict):
        path = f"/{table}?on_conflict={on_conflict}"
        # NOTE: on this PostgREST version, resolution=merge-duplicates alone
        # triggers ON CONFLICT DO UPDATE; adding resolution=upsert disables it.
        headers = {"Prefer": "resolution=merge-duplicates,return=minimal"}
        self.request("POST", path, rows, headers)

    def get(self, path):
        _, data = self.request("GET", path)
        return data


def build_books(rest):
    """Merge book metadata: Luganda names/codes from the Luganda file,
    English names from Bolls get-books (fallback list), chapter counts from
    the Luganda book definitions (standard Protestant canon)."""
    lug_path = download(LUG_URL, "lug.json.gz")
    with gzip.open(lug_path, "rt", encoding="utf-8") as f:
        lug = json.load(f)

    en_names = {}
    try:
        books_path = download(BOLLS_BOOKS_URL, "bolls_books_web.json")
        for b in json.load(open(books_path, encoding="utf-8")):
            try:
                bid = int(b.get("bookid"))
            except (TypeError, ValueError):
                continue
            if 1 <= bid <= 66 and b.get("name"):
                en_names[bid] = b["name"]
    except Exception as e:
        log(f"  WARN: Bolls get-books failed ({e}); using fallback English book names")

    rows = []
    for idx, book in enumerate(lug["books"], start=1):
        rows.append({
            "id": idx,
            "code": book["code"],
            "name_en": en_names.get(idx) or FALLBACK_BOOK_NAMES_EN[idx - 1],
            "name_lug": book.get("name"),
            "testament": book["testament"],
            "chapters_count": len(book["chapters"]),
        })
    rest.upsert("bible_books", rows, "id")
    log(f"  bible_books upserted: {len(rows)} books")
    return rows, lug


def iter_luganda_rows(lug, books_by_id, translation_id):
    mismatches = []
    total = 0
    for idx, book in enumerate(lug["books"], start=1):
        meta = books_by_id[idx]
        chapters = lug["text"][book["code"]]
        for ch_idx, verses in enumerate(chapters, start=1):
            expected = book["chapters"][ch_idx - 1] if ch_idx - 1 < len(book["chapters"]) else None
            if expected is not None and expected != len(verses):
                mismatches.append(f"{book['code']} ch{ch_idx}: file has {len(verses)} verses, metadata says {expected}")
            for v in verses:
                text = clean_text(v.get("t"))
                if not text:
                    continue
                num = int(v.get("n"))
                total += 1
                yield {
                    "translation_id": translation_id,
                    "book_id": idx,
                    "book_en": meta["name_en"],
                    "book_lug": meta["name_lug"],
                    "chapter": ch_idx,
                    "verse": num,
                    "reference": f"{meta['name_en']} {ch_idx}:{num}",
                    "reference_lug": f"{meta['name_lug']} {ch_idx}:{num}" if meta["name_lug"] else None,
                    "text": text,
                }
    log(f"  luganda parse: {total} verses; chapter-count mismatches: {len(mismatches)}")
    for m in mismatches[:15]:
        log(f"    mismatch: {m}")


def iter_bolls_rows(code, books_by_id, translation_id):
    path = download(BOLLS.format(code=code), f"{code}.json")
    data = json.load(open(path, encoding="utf-8"))
    total = 0
    skipped = 0
    for rec in data:
        try:
            book_id = int(rec.get("book"))
            chapter = int(rec.get("chapter"))
            verse = int(rec.get("verse"))
        except (TypeError, ValueError):
            skipped += 1
            continue
        if book_id < 1 or book_id > 66:
            skipped += 1
            continue
        meta = books_by_id.get(book_id)
        if not meta or chapter > meta["chapters_count"]:
            skipped += 1
            continue
        text = clean_text(rec.get("text"))
        if not text:
            skipped += 1
            continue
        total += 1
        yield {
            "translation_id": translation_id,
            "book_id": book_id,
            "book_en": meta["name_en"],
            "book_lug": meta["name_lug"],
            "chapter": chapter,
            "verse": verse,
            "reference": f"{meta['name_en']} {chapter}:{verse}",
            "reference_lug": f"{meta['name_lug']} {chapter}:{verse}" if meta["name_lug"] else None,
            "text": text,
        }
    log(f"  bolls {code} parse: {total} verses kept, {skipped} skipped (apocrypha/out-of-range/empty)")


def load_version(rest, code, cfg, books_by_id, translation_ids, lug_data, batch_size):
    tid = translation_ids[code]
    log(f"Loading {code} (translation_id={tid}) ...")
    if cfg["kind"] == "luganda":
        rows_iter = iter_luganda_rows(lug_data, books_by_id, tid)
    else:
        rows_iter = iter_bolls_rows(cfg["code"], books_by_id, tid)

    batch, n = [], 0
    for row in rows_iter:
        batch.append(row)
        if len(batch) >= batch_size:
            rest.upsert("bible_texts", batch, "translation_id,book_id,chapter,verse")
            n += len(batch)
            log(f"  {code}: {n} verses upserted...")
            batch = []
    if batch:
        rest.upsert("bible_texts", batch, "translation_id,book_id,chapter,verse")
        n += len(batch)
    log(f"  {code}: DONE — {n} verses")
    return n


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", default="", help="Comma-separated translation codes to load (default: all)")
    parser.add_argument("--batch-size", type=int, default=750)
    args = parser.parse_args()

    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    env = load_env_local(os.path.join(project_root, ".env.local"))
    base_url = env.get("NEXT_PUBLIC_SUPABASE_URL") or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
    secret = env.get("SUPABASE_SECRET_KEY") or os.environ.get("SUPABASE_SECRET_KEY")
    if not base_url or not secret or "PASTE" in secret:
        sys.exit("ERROR: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SECRET_KEY not found in .env.local")

    rest = Rest(base_url, secret)
    log(f"Supabase: {base_url}")

    books_rows, lug_data = build_books(rest)
    books_by_id = {b["id"]: b for b in books_rows}

    translations = rest.get("/bible_translations?select=code,id")
    translation_ids = {t["code"]: t["id"] for t in translations}
    missing = [c for c in VERSIONS if c not in translation_ids]
    if missing:
        sys.exit(f"ERROR: translations missing in DB (apply the bible_versions_library migration first): {missing}")

    wanted = [c.strip() for c in args.only.split(",") if c.strip()] or list(VERSIONS.keys())
    unknown = [c for c in wanted if c not in VERSIONS]
    if unknown:
        sys.exit(f"ERROR: unknown codes {unknown}; known: {list(VERSIONS.keys())}")

    totals = {}
    for code in wanted:
        totals[code] = load_version(rest, code, VERSIONS[code], books_by_id, translation_ids, lug_data, args.batch_size)

    log("ALL DONE: " + ", ".join(f"{k}={v}" for k, v in totals.items()))


if __name__ == "__main__":
    main()
