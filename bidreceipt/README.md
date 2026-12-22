# BidReceipt ledger v1 prototype
Local prototype only. Not deployed, not public, not indexed. Akram handles domain purchase and attorney clearance.

## Run
python3 pull.py
Regenerates data/awards.json, data/data-quality.json and site/ HTML from the USAspending API (free, no key).

python3 pull.py --offline
Regenerates site/ and data/data-quality.json from the cached data/awards.json only, keeping the cached as-of date. Pages state that the build was regenerated offline. Use only when network egress is unavailable; it is not a fresh pull.

## Status (2026-12-22, after live pull and Week 4 build)
Week 3 live 10-NAICS pull completed 2026-12-22 in a normal session: 2,000 real
awards, 200 per NAICS, 3,379 pages before the checker. Week 4 then added the
free eligibility checker v0 (site/checker.html), bringing the local build to
3,380 pages, and coded the stratified sampling fix in pull.py (top 50 by amount
in each of four bands per NAICS, $25,000 to $5,000,000). The banded live pull
has not run yet: background sessions are denied egress to api.usaspending.gov,
so pages on disk still show the cached top-by-amount pull with its effective
floor of $2,977,214, labeled honestly, plus an offline-regeneration note.
Offline regeneration reuses the cached sample logic verbatim. Intake spec and
pricing draft: docs/week-4-checker-intake-pricing.md. Nothing deployed.

## What is on disk (cached pull, as of 2026-12-22, verified by file count)
2,000 real awards across 10 NAICS, 200 per NAICS. Filter: $25,000 to $5,000,000, action dates from 2025-01-01, top 200 per NAICS by amount. Effective range in this pull is $2,977,214 to $5,000,000 because of the top-by-amount cap, so awards below that floor are absent, not just underrepresented; the stratified band fix is coded and awaits one live pull. 3,380 HTML pages total: 1,328 contractor, 10 NAICS, 40 agency, 2,000 award detail, 1 home, 1 eligibility checker. sitemap.xml has 3,380 entries. Sitemap loc values are paths, not absolute URLs, because no domain is purchased or cleared; prefix with the cleared https origin before any deploy and do not submit as-is. 656 contracts ending in 2027 in the pull. Disclaimer, source and as-of footer verified on all 3,380 HTML pages. 41,179 internal links checked, 0 broken. Zero em dashes or en dashes in site, docs, README or pull.py.

## Data quality (cached pull, data/data-quality.json)
2,000 rows, 0 duplicates removed by award ID, 0 missing UEI, 0 missing award ID, 0 missing start or end date, 0 end-before-start, 1,207 already ended before the pull date (period shown as reported, flagged on the award page), 0 missing amount, 0 amounts outside the filter, 16 awards at the $5,000,000 cap, median amount $4,754,191, 0 missing NAICS code, 0 missing agency, 0 missing description, 38 missing city or state. Missing UEI handling: no contractor page is created, the award page shows UEI not reported and the recipient is not linked. Flagged rows are kept and labeled, not silently dropped; only exact duplicates are removed.

## Limits, stated on every page
- Bounded sample, not the full market. Sorted by amount with a per-NAICS cap, so the effective floor is far above $25,000 (see above).
- USAspending lags; DoD data delayed about 90 days. Verify at official source.
- No SAM entity or exclusion data in v1. SAM API limit is 10 requests/day without an entity role, 1,000/day with a role. That decision is Akram's and blocks freshness at scale.
- City/state only, no points of contact, no DUNS, no street addresses.
- Certifications not verified in v1; self-attested labeled, exclusions marked not checked.
- No scraping of SAM.gov, SBA, or state portals. Federal API and bulk sources only.
- Disclaimer on every page: not a government agency, not affiliated with SAM.gov, SAM registration is free, not legal advice, not an eligibility determination.

## Files
- pull.py: data pipeline and static site generator (10 NAICS in code, --offline for cached regeneration)
- data/awards.json: raw bounded pull with as-of date and sample logic
- data/data-quality.json: data quality counts and notes for the last build
- site/: generated HTML plus sitemap.xml (open site/index.html locally)
- docs/week-2-12-plan.md, docs/evidence-packet-template.md, docs/sample-packet.md, docs/week-4-checker-intake-pricing.md
