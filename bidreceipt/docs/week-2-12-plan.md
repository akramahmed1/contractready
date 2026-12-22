# BidReceipt weeks 2 to 12 execution plan
Authorized by Akram 2026-12-22. Akram handles domain purchase and attorney clearance. No public deploy, posting, outreach, or spend without his explicit go per step.

## Metrics that decide
- Paid evidence packets at $499 or more: target 10 by day 90, gate check day 45 (at least 3 paid or 5 qualified buyer conversations with packet offers made).
- Subscribers $79 to $129/mo: target 25 by day 90 (only after packet proof).
- Packet delivery time: under 4 human hours by packet 10, tracked per packet.
- Ledger: pages indexed, search impressions, free checker completions (after deploy approval).
- Kill gates: day 45 no paid packet and under 5 qualified conversations = stop distribution spend of time, reassess wedge. Day 90 under 10 paid packets and under 25 subscribers = kill paid layer, keep ledger as portfolio asset.

## Week by week
Week 2 (Muse): Ledger v1 prototype done locally: 1,000 USAspending awards, 5 NAICS, contractor/agency/NAICS pages, expiring 2027 watch. Packet template + sample done. Owner Akram: domain, attorney clearance, SAM entity role decision.
Week 3 (Muse): Expand pull to 10 NAICS, add award detail pages, sitemap, internal linking, data quality checks (dedupe, stale dates, amount outliers). Add SAM exclusions check design (needs API role decision). Akram: approve deploy target or keep local.
Week 3 status: DONE 2026-12-22. Live 10-NAICS pull completed in a normal session: 2,000 awards, 1,328 contractors, 40 agencies, 656 contracts ending in 2027, effective floor $2,977,214 from top-by-amount sampling. SAM exclusions design still needs the API role decision.
Week 4 (Muse): Free eligibility checker v0 (pass/fail/unknown, unknown-heavy by design), packet order intake form spec, pricing page draft (no publish without approval). Gate: ledger ready to deploy pending name/domain clearance.
Week 4 status 2026-12-22: Checker v0 built locally (site/checker.html, client-side only, verdict logic unit-tested, copyable receipt), intake spec and pricing draft written in docs/week-4-checker-intake-pricing.md, stratified sampling fix coded in pull.py (four amount bands, top 50 each per NAICS) with offline regeneration reusing cached sample logic verbatim. Local build verified: 3,380 pages, disclaimer on all, 41,179 internal links, 0 broken, zero em or en dashes. Remaining Week 4 step: one live banded pull in a session with egress (background sessions are denied), so small-contractor-sized awards down to $25,000 actually appear.
Week 5 (Muse + Akram): Packet concierge dry runs: 3 sample packets on live solicitations, time tracked, template tightened. Akram reviews packet quality and price.
Week 6 (Muse): Monitoring/alerts design (expiry, recompete, new awards by NAICS/agency), connector rename spec (cap fix first), rename checklist for existing ContractReady assets.
Week 7 (Akram go required): First distribution assets drafted: LinkedIn newsletter data finding, APEX/SBDC briefing one-pager, creator demo script. Nothing sent or posted without per-item approval.
Week 8: Day 45 gate review against metrics. Decide continue, narrow NAICS, or kill.
Weeks 9-10 (Muse): If gate passes: packet production system (checklists, source library, QA), subscriber monitoring v1, second data source (Federal Register rule pages, agency forecasts curated).
Week 11 (Muse + Akram): Pricing test review ($499 vs $999 packet, bundle), consultant/prime channel interviews only if Akram approves outreach list.
Week 12: Day 90 gate review. Written verdict: scale, hold as portfolio, or kill. No silent continuation.

## Dependencies
- Domain + attorney clearance (Akram): blocks public deploy and marketing, not local build.
- SAM.gov entity role (Akram decision): 10 requests/day without role vs 1,000/day with role. Blocks exclusions/entity freshness at scale. USAspending needs no key.
- Existing ContractReady assets: readiness score, opportunities, connector. Rename only after clearance; connector cap fix before any submission.
- Legal lines every week: SAM registration free, no win claims, flat fees only, no client credentials, evidence not legal determination, no government affiliation signals.
