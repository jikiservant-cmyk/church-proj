# Luganda Bibles hunt — what exists online beyond what we've loaded

_Hunt date: 2026-12-29. Baseline already in our DB: Biblica **OLCB** (`lug-olcb`, CC BY-SA 4.0)
plus English WEB/KJV/ASV (public domain) in `projection.bible_texts`._

## Headline
YouVersion/Bible.com lists **six** Luganda versions in total. Five are Bible Society of Uganda
(BSU) editions *different* from the Biblica OLCB we loaded. All five are readable in the
Bible.com/Bible.is apps for free, but **none was found as an openly-licensed bulk text download**
(no CC / public-domain data file). Loading any of them into our multi-tenant SaaS database needs
the publisher's permission (BSU) or a DBP/Bible.is partner key — presence on a reader site is not
a data licence.

| Code | Edition | Publisher | Canon | Where it lives online | Open bulk text? |
|---|---|---|---|---|---|
| `EEEE` / LCB | Endagaano Enkadde n'Endagaano Empya (= OLCB, **already loaded**) | Biblica | 66 | bible.com, biblica.com, open.bible, eBible (`lug`) | ✅ CC BY-SA 4.0 — loaded |
| `LB03` | Luganda Bible 2003 | Bible Society of Uganda | 66 | bible.com (id 2808), bible.is text+audio ("2003 Bible Society of Uganda") | ❌ app/reader only; © 2003 BSU |
| `LBwD03` | Luganda DC Bible 2003 | Bible Society of Uganda | 66 + Deuterocanon | bible.com (id 2804) read+audio | ❌ © 2003 BSU, audio ℗ 2005 Hosanna |
| `LUG68` | Ekitabo Ekitukuvu ekiyitibwa Baibuli… (1968) | Bible Society of Uganda | 66 | bible.com (id 1829) | ❌ older/formal language |
| `LBR` | EKITABO EKITUKUVU, BAIBULI | Bible Society of Uganda | 66 (?) | bible.com (id 1423), linked from Scripture Earth | ❌ edition details unclear |
| `BIBU1` | BIBULIYA ENTUKUVU, "Second Edition" | Bible Society of Uganda | lists Deuterocanonical books on its page | bible.com (id 2182) | ❌ formal-language edition |
| — (unattributed) | "Baibuli Entukuvu" HTML text at World Bible Reading | unattributed on site | 66 | worldbiblereading.com/luganda-bible (full HTML, free to read) | ⚠️ distinct text, licence/source not stated — permission needed before any harvest |

Sources: Bible.com Luganda language page (six versions listed); 4training's Luganda overview
(formal BIBU1, outdated 1968, LB03 "especially easy to read… simpler grammar", EEEE freely
licensed CC BY-SA); Scripture Earth `lug` index (Bible.is "Oluganda 2003 Edition" + OLCB +
LBR/LB03/LBwD03 on Bible.com); Biblica © 2003 BSU notice on the LBwD03 audio page.

## Verified-distinct extra text: World Bible Reading HTML
Their free HTML Bible is **not** the OLCB — John 3:16 differs:
- WBR: *"Kubanga Katonda bwe yayagala, ensi bw'ati, n'okuwaayo n'awaayo Omwana we eyazaalibwa omu
  yekka … aleme okubula, naye abeere n'obulamu obutaggwaawo."*
- Loaded OLCB: *"Kubanga Katonda bwe yayagala ensi, bw'atyo n'awaayo Omwana we omu yekka …
  aleme kuzikirira, wabula afune obulamu obutaggwaawo."*

Book names also differ (WBR: Ekyabalamuzi = Judges, Oluyimba lwa Sulemaani, Ebikolwa;
OLCB: Balam, Oluyimba, Ebikolwa by'Abatume). It is most likely an older BSU text republished as
HTML. The pages checked carry **no source attribution or licence statement** — treat as
"readable online, not loadable" until the edition is identified and permission confirmed.

## Audio (same texts, different media — not new translations)
- **LB03 audio Bible on archive.org** (`bible_Audio_Luganda2003`): 785 files, chapter MP3s
  (e.g. `1corinthians/001.mp3`) — a full audio edition exists; uploader/licence on the item is thin.
- OLCB audio + Lumo/Gospel film + JESUS Film in Luganda via Bible.is / Scripture Earth links.
- Global Recordings Network Luganda recordings (Scripture Earth).

## Print lead
BSU's own shop sells a **2022 Luganda edition** ("EKIGAMBO KYA KATONDA with the Current Luganda",
interconfessional BSU translation, portable softcover) — likely a revision in the LB03 line.
Print only; a digital-licensing conversation with BSU would cover print/digital rights together.

## Checked and ruled out (for Luganda text downloads)
- **Bolls.life** — 33 languages in its catalogue; **no Luganda** entry at all.
- **eBible.org** — only the Biblica OLCB for Luganda (`lug`, incl. `lug_html.zip` same text).
- **apravint/bible-texts & thiagobodruk/bible** (the GitHub JSON corpora we used) — Luganda =
  OLCB only (`lug.json.gz` / `lg_olcb`); no other Ugandan-language files found in those releases.
- **archive.org text search** — no usable Luganda Bible text item found (audio item above aside).
- **JW.org Luganda NWT** — could not verify a Luganda New World Translation from JW sources
  checked in this hunt; even if it exists, rights would be the Watch Tower's.
- Android "Luganda Bible — Baibuli Entukuvu" apps embed a Luganda+KJV database — app-only,
  provenance/licence unclear; not a data source.

## Adjacent Ugandan-language Bibles (future expansion, not Luganda)
Found online/in print for other Ugandan languages — Acoli (Aco85), Lango NT (La79), Kakwa NT
(KNT77), Dhopadhola + Catholic (DHOPE/DHOCDC), Lusoga, Ateso, Alur, Rufumbira NT, Runyankole/
Rukiga — mostly via Bible.com or BSU's shop. Our schema currently pairs Luganda+English, so
these would need a generalised language model before loading.

## Recommended access paths (in priority order)
1. **LB03 — ask Bible Society of Uganda for a digital licence.** It's the simple-grammar modern
   text most congregations would actually read, BSU already distributes it digitally via
   YouVersion/Bible.is, and our use (church projection in a SaaS) is a classic licensing case.
   Contact via shop.biblesociety-uganda.org.
2. **DBP / Bible.is (Faith Comes By Hearing, Digital Bible Society).** Bible.is already carries
   the 2003 BSU text+audio; DBP v4 is an open-source delivery API — content access is via a
   partner API key. Worth registering/requesting a key stating the projection use-case.
3. **Identify + clear the World Bible Reading HTML text.** Confirm which edition it is and get
   the site owner's written permission before any HTML harvest; if it's a PD-era BSU text,
   document that provenance in `bible_translations.attribution`.
4. **LBwD03** after LB03, if we target Catholic parishes — needs Deuterocanonical books
   (ids > 66) in our book model first.

_Nothing new was loaded into the database in this hunt — deliberately: every additional Luganda
edition found is © Bible Society of Uganda (or unattributed), and bulk-loading reader-site text
without permission would put the product at risk. The moment BSU/DBP permission lands, the
existing loader (`scripts/load_bible_versions.py` pattern: parse → clean → batch upsert into
`bible_texts`) can ingest LB03 the same day._
