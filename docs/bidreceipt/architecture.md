# BidReceipt architecture

Status: design for the rebuild inside the former ContractReady repo, branch bidreceipt-ledger-v1. Nothing in this document authorizes a deploy, a public launch, a domain purchase, or live payments. Those stay gated on the open decisions in section 12.

Date of record for the data facts below: 2026-12-22.

## 1. Product shape

BidReceipt has three layers, in this order of trust:

1. Free federal ledger. Public pages built from USAspending award records: contractor pages by UEI, NAICS pages, agency pages, award detail pages, and a recompete watch of contracts ending in a stated window. Current local pull: bidreceipt/data/awards.json with 2,000 awards, 200 per NAICS across 10 NAICS codes, banded sample, effective floor $219,322 (minimum amount in pull $219,321.58 per bidreceipt/data/data-quality.json), ceiling $5,000,000, action dates from 2025-01-01. It is a bounded sample, never the full market, and every page says so.
2. Paid evidence packet. A $499 flat fee concierge packet per solicitation: pass, fail, or unknown per requirement, with quoted solicitation text and cited sources, incumbent and award receipts, and a pursue, partner, or pass recommendation with reasons. Unknown is never rounded to pass.
3. Monitoring. $79 per month subscription for registration expiry, recompete, and new award alerts by NAICS and agency. Sold only after packet proof, per the week 2 to 12 plan gates.

Plus a read-only MCP server so agents can query the ledger and guidance. MCP is a distribution surface for the free layer, not a separate product.

Non-goals for v1: no proposal writing, no bid submission, no SAM.gov registration service, no credential handling, no state or local ledger, no scraping of SAM.gov, SBA, or state portals, no success fees, no contingent fees, no earnings or win claims.

## 2. System overview

One Next.js 15 App Router application (the existing app in src/), one Neon Postgres database accessed through Drizzle, Clerk for auth, Stripe for payments (test mode until the live key decision), Resend for transactional email, Railway for hosting. The ledger data pipeline is bidreceipt/pull.py today; in the database-backed design it becomes an ingest job that writes to Postgres instead of generating static HTML, and the Next.js app renders ledger pages from the database with static generation and revalidation.

```text
USAspending API (no key) ----> bidreceipt/pull.py (ingest job)
                                   |  validate, dedupe, data quality counts
                                   v
SAM.gov API (SAMGOV_API_KEY,   Neon Postgres (Drizzle schema)
 optional, quota guarded) ---->  awards, contractors, agencies, naics,
                                   packets, subscriptions, rate_limits,
                                   users, stripe_events, notification_log
                                   |
        +--------------------------+---------------------------+
        v                          v                           v
  Next.js web app            MCP endpoint /mcp          Admin console
  ledger pages (SSG/ISR)     read-only tools,           packet queue,
  checker, pricing,          persistent rate limits,    reconcile, refunds
  packet intake, dashboard   SAM quota protection
        |                          |
        v                          v
  Clerk auth                 Anonymous callers and
  Stripe Checkout (test)     signed-in callers (higher cap)
  Resend email
```

Design principles:

- The free ledger must work with zero paid dependencies: no SAM key, no Stripe, no email provider. Every optional integration degrades to a labeled state, never to silent stale data presented as live.
- Evidence over assertion. Every user-facing number carries source, as-of date, and sample logic. Every eligibility output carries pass, fail, or unknown with a citation or an explicit not-checked label.
- Flat fees only, stated everywhere money appears.
- PII minimization by construction: the ledger stores city and state only. No points of contact, no DUNS, no street addresses, no ZIP codes in BidReceipt surfaces.
- Abuse controls live in shared persistent storage, never in process memory. The known failure of the current anonymous MCP cap on Railway (in-process counters plus rotating proxy IPs) is the motivating defect; section 7 is the fix design.

## 3. Web application

### 3.1 Routes

Public, indexable (after domain and attorney clearance):

- / : home. Ledger summary counts, NAICS and agency indexes, recompete watch preview, checker and packet calls to action, disclosure block.
- /ledger : ledger home with search by contractor name or UEI.
- /contractors/[uei] : contractor receipt page. Awards in pull, total, NAICS and agency links, contracts ending in the watch window, certifications not verified label, exclusions not checked label.
- /naics/[code] : NAICS page with the bounded sample table.
- /agencies/[slug] : agency page, bounded sample labeled, never presented as full agency spend.
- /awards/[slug] : award detail. Recipient, UEI, city and state, amount, agency and sub agency, NAICS, period, award type, description, data quality flags.
- /checker : free eligibility checker. Client-side only in v1; selections are never sent or stored. Eight checks, unknown by default, best possible result is no fail on checked items, never a clean pass.
- /pricing : free layer, $499 packet, $79 per month monitoring, flat fee and no success fee lines, SAM registration is free line, APEX Accelerators pointer.
- /connect : MCP connector documentation page.
- /llms.txt : machine-readable agent description.
- /legal/terms, /legal/privacy, /legal/refunds : attorney-reviewed before any public deploy or live payment. Draft banners stay until then.

Signed in (Clerk):

- /dashboard : account home. Packet orders and status, subscription status, saved NAICS and agency watches.
- /dashboard/packets/[id] : packet intake status and delivered packet download.
- /dashboard/monitoring : watch configuration and alert history.
- /admin : operator console. Packet queue, intake review, delivery, Stripe reconciliation, refunds, rate limit and SAM quota dashboards. Admin role required, checked server-side on every action.

API routes:

- POST /api/packets/intake : authenticated packet intake submission.
- POST /api/checkout/packet : create Stripe Checkout session for the $499 packet.
- POST /api/checkout/monitoring : create Stripe Checkout session in subscription mode for $79 per month.
- POST /api/billing/portal : Stripe customer portal session for subscription management and cancellation.
- POST /api/webhooks/stripe : Stripe webhook, signature verified, idempotent.
- POST /mcp : MCP Streamable HTTP endpoint, single JSON responses, no SSE.
- POST /api/admin/reconcile : admin or cron-secret reconciliation sweep.

### 3.2 Rendering and caching

Ledger pages are statically generated at build or first request and revalidated on ingest (on-demand revalidation by path tag after a successful pull, plus a time-based fallback). Award, contractor, NAICS, and agency pages must render without a database hit on the hot path once cached, because the free ledger is the SEO and agent-discovery surface and must survive traffic spikes and database outages with last-good content. Every ledger page footer carries: source, pull date, sample logic with effective range, bounded sample warning, USAspending lag note including the roughly 90 day Department of Defense delay, independence disclosure, SAM registration is free, certifications self-attested unless verified, exclusions status, and not legal advice and not an eligibility determination.

Sitemap entries are absolute URLs built from the cleared production origin only. Until a domain is purchased and cleared, sitemap generation uses a configured base URL env var and is not submitted anywhere. Robots disallows /dashboard/, /admin, and /api/, allows the ledger, and does not advertise the MCP endpoint as a crawl target.

### 3.3 What happens to the legacy ContractReady surfaces

The existing lesson library, tiers, bid kits, readiness score, and opportunity directory are legacy product, not BidReceipt. The rebuild decision (retire, keep behind a legacy flag, or migrate bid kit requests into packet intake) is an open decision in section 12. Architecture assumption: legacy routes are removed from navigation and sitemap at rebrand, existing purchasers keep access through their paid term if any exist, and no new legacy checkout sessions are created after the BidReceipt pricing page ships. The audit document lists the rebrand points that force this decision file by file.

## 4. Ledger data pipeline

### 4.1 Current state: bidreceipt/pull.py

pull.py pulls from the USAspending API (api.usaspending.gov, free, no key) with these bounds, stated on every generated page:

- 10 NAICS codes: 541511, 541512, 541611, 561720, 236220, 541330, 541519, 561210, 561612, 237310.
- Award amount filter $25,000 to $5,000,000, stratified into four amount bands per NAICS, top 50 by amount in each band, 200 per NAICS, 2,000 total.
- Action-date window from 2025-01-01 to pull date. Award type codes A, B, C, D.
- Fields pulled are limited to award ID, recipient name, recipient UEI, amount, awarding agency and sub agency, start and end dates, NAICS, description, recipient city and state, contract award type, and generated internal ID. No points of contact, no DUNS, no street addresses, no ZIP.
- Dedupe by generated_internal_id falling back to Award ID. Exact duplicates removed; all other flagged rows kept and labeled, never silently dropped.
- Data quality counts written to bidreceipt/data/data-quality.json: missing UEI, missing dates, end before start, already ended, missing amount, amount outside filter, at-cap count, median, min and max, missing NAICS, agency, description, city or state, per-NAICS counts.
- Offline mode regenerates from cached awards.json reusing the cached sample logic verbatim, so new sampling code can never redescribe old cached data. Pages state the offline regeneration.

Known documentation drift to fix at ingest time: bidreceipt/README.md and bidreceipt/docs/week-2-12-plan.md still describe the pre-band pull with an effective floor near $2,977,214, while data-quality.json records the banded pull with minimum $219,321.58. The pipeline must treat data-quality.json and awards.json sample_logic as the source of truth and regenerate README facts from them, or the docs must be corrected in the same change as any new pull.

### 4.2 Database-backed ingest design

The static HTML generator is replaced by an ingest job with the same pull and validation logic, writing to Postgres:

1. Pull: same USAspending queries, same bands, same field allowlist. The field allowlist is enforced in code: any new field requires a PII review note in this document before it is stored or shown.
2. Stage: write raw rows to a staging table keyed by pull run ID, with the exact request parameters and response metadata.
3. Validate: run the data quality checks. A pull fails closed (no publish) if row count per NAICS deviates from expectation beyond a stated tolerance, if duplicate rate spikes, if amounts fall outside the filter, or if required fields go missing above threshold. Flagged-but-kept rows publish with their flags.
4. Publish: upsert contractors, agencies, naics, and awards in one transaction per pull run; mark awards not seen in the new pull as superseded rather than deleting them, so packet citations to an award page keep resolving. Record pull run metadata: as-of date, sample logic text, effective min and max, counts, data quality JSON.
5. Revalidate: trigger Next.js on-demand revalidation for changed ledger paths and regenerate the sitemap.
6. Report: ingest summary to the admin console and a log line with counts only, no PII beyond what the ledger itself publishes.

Cadence: weekly pull is enough for v1 given USAspending lag. Manual trigger from admin plus a scheduled job. The job runs outside the web process (Railway cron or a one-off command) so a slow pull never blocks requests.

Sampling honesty rules that must survive the move to the database:

- The sample logic text, including bands and effective range, is stored with the pull run and rendered from the database, never hard-coded in page templates.
- Contractor totals are labeled as totals within this pull, never as lifetime federal revenue.
- Expiring-contract lists are labeled as a recompete watch signal from the bounded sample, with verify-at-source language.
- Already-ended awards stay visible with period shown as reported; they are not hidden to make the ledger look fresher than it is.

### 4.3 SAM.gov data, when and only when a key exists

SAM.gov API key comes from the SAMGOV_API_KEY environment variable. The product ships without it. Without a key: no entity data, no exclusion data, exclusions labeled not checked in v1, certifications labeled self-attested or not verified. With a key: entity registration status and exclusions may be checked for packet work and, later, contractor pages, subject to the quota design in section 7.3. SAM limits: 10 requests per day without an entity role, 1,000 per day with an entity role. That gap is the whole design constraint: at 10 per day, SAM calls are a scarce operator resource reserved for paid packet verification, never spent on anonymous traffic. No scraping of SAM.gov under any configuration; API and bulk sources only.

## 5. Data model

Neon Postgres, Drizzle schema in src/db/schema.ts. Existing tables (users, purchases, leads, bid_kit_requests, opportunity_profiles, notification_log, lesson_progress, readiness_assessments, reconcile_cases, stripe_events, analytics_events) stay until the legacy decision; BidReceipt adds the tables below. Money is integer cents. Timestamps are timestamptz. Text status fields carry a check constraint or an application-level enum with a comment listing allowed values, matching the existing schema style.

### 5.1 Ledger tables

pull_runs
- id: serial primary key
- as_of: date, the pull date shown on pages
- source: text, for example usaspending
- sample_logic: text, the exact bounded-sample statement rendered on pages
- naics_codes: text array or JSON text of codes present
- award_count, contractor_count, agency_count: integer
- min_amount_cents, max_amount_cents, median_amount_cents: bigint or integer cents
- data_quality: JSON text, the full counts object
- offline_regeneration: boolean
- status: text, staged, published, failed
- created_at, published_at: timestamp

naics
- code: text primary key, 6 digits
- title: text
- in_ledger: boolean, whether the code is part of the current pull set
- updated_at: timestamp

agencies
- id: serial primary key
- name: text unique
- slug: text unique
- parent_name: text nullable, for sub agency rollup display
- created_at, updated_at: timestamp

contractors
- uei: text primary key, 12 character UEI as reported
- legal_name: text, recipient name as reported, most recent pull wins with history note
- city: text nullable
- state: text nullable, 2-letter code
- first_seen_pull_id, last_seen_pull_id: integer references pull_runs
- certifications_status: text, not_verified in v1; later self_attested or sba_verified with source and as-of fields
- exclusions_status: text, not_checked in v1; later checked_clear or checked_flagged with checked_at and source
- created_at, updated_at: timestamp
- Index on legal_name for search. No street address, no ZIP, no DUNS, no point of contact columns exist. That absence is deliberate and reviewed.

awards
- id: serial primary key
- generated_internal_id: text unique, dedupe key
- award_id: text, the PIID or award ID as reported
- slug: text unique, award ID slug plus short hash suffix to avoid collisions
- contractor_uei: text nullable references contractors, null when UEI not reported
- recipient_name: text, as reported, kept even when UEI is missing
- agency_id: integer references agencies
- sub_agency_name: text nullable
- naics_code: text references naics
- amount_cents: bigint
- start_date, end_date: date nullable
- award_type: text nullable
- description: text nullable
- city: text nullable
- state: text nullable
- flags: JSON text array, data quality flags such as end_before_start, already_ended, missing_uei
- pull_run_id: integer references pull_runs, the run that last saw this award
- superseded_at: timestamp nullable, set when a later pull no longer contains the award
- created_at, updated_at: timestamp
- Indexes: contractor_uei, naics_code, agency_id, end_date for expiring queries, amount_cents.

### 5.2 Commerce and operations tables

users (existing, extended)
- id: text primary key, Clerk user ID
- email: text nullable
- role: text, customer or admin, default customer
- stripe_customer_id: text nullable, added for subscriptions and portal
- created_at: timestamp

packets
- id: serial primary key
- user_id: text references users
- status: text, intake_received, under_review, in_progress, delivered, declined, refunded
- company_legal_name: text
- uei: text
- solicitation_number: text
- solicitation_url: text, official posting link, validated https
- solicitation_naics: text, 6 digits
- set_aside_type: text nullable, as stated in the posting
- offer_due_at: timestamp with timezone stored, plus due_timezone text as entered
- certifications_claimed: JSON text array of objects with name and basis, sba_verified or self_attested
- sam_registration_expires_on: date nullable, as shown in SAM.gov per intake
- incumbent_known: boolean, incumbent_source text nullable
- buyer_questions: text
- contact_name, contact_email, contact_phone: text, delivery contact only, consent recorded
- consent_version: text, delivery-only consent text version
- ack_version, ack_at: acknowledgment audit, same pattern as purchases
- verdict: text nullable, pursue, partner, pass, insufficient_evidence
- delivery_url: text nullable, signed or access-controlled packet document location
- analyst_notes: text nullable, admin only, never returned to the customer API
- human_minutes: integer nullable, time tracked per packet for the under-4-hours kill gate
- stripe_session_id: text unique nullable
- stripe_payment_intent_id: text nullable
- amount_cents: integer, 49900 at launch price
- refunded: boolean, stripe_refund_id: text nullable
- created_at, updated_at, delivered_at: timestamp
- Indexes: user_id, status, offer_due_at.

subscriptions
- id: serial primary key
- user_id: text references users
- stripe_subscription_id: text unique
- stripe_customer_id: text
- status: text mirroring Stripe, active, trialing, past_due, canceled, unpaid, incomplete
- plan: text, monitoring_79
- current_period_end: timestamp
- cancel_at_period_end: boolean
- created_at, updated_at: timestamp
- Index on user_id and status. Entitlement checks read this table, never Stripe on the request path.

watches
- id: serial primary key
- user_id: text references users
- naics_code: text nullable
- agency_id: integer nullable
- keyword: text nullable
- alert_types: JSON text array, registration_expiry, recompete, new_award
- active: boolean
- created_at, updated_at: timestamp

alert_events
- id: serial primary key
- watch_id: integer references watches
- user_id: text
- kind: text
- dedupe_key: text unique, so the same recompete never alerts twice
- payload_summary: text, counts and links only
- sent_at: timestamp nullable
- created_at: timestamp

stripe_events (existing)
- id: text primary key, Stripe event ID
- type, status (received, processed, failed), error, created_at
- Idempotency and reconciliation log for every webhook.

notification_log (existing, extended types)
- id, user_id, email, type, subject, status (sent, skipped, failed), error, created_at
- New types: packet_received, packet_delivered, packet_declined, monitoring_alert, subscription_started, subscription_canceled, payment_failed.
- Bodies are not stored.

### 5.3 Rate limit and quota tables

rate_limits
- bucket_key: text, hashed caller identity plus scope, for example mcp_anon plus hash; never a raw IP
- window_start: timestamp, start of the fixed window, UTC day for daily caps
- count: integer
- limit_value: integer, the cap in force when the row was created, for audit
- updated_at: timestamp
- Primary key: bucket_key plus window_start.
- Increment is a single atomic upsert: insert with count 1 on conflict increment, returning the new count. The request is allowed only when the returned count is at or below the cap. No read-then-write race.
- Old windows pruned by a scheduled delete, retention 35 days for abuse review, then gone.

sam_quota
- quota_date: date primary key, UTC
- budget: integer, configured daily SAM request budget, default 0 without a key, at most 8 without entity role to keep headroom under the 10 per day limit, raised only when the entity role is confirmed
- used: integer, incremented atomically before each SAM call, refunded only on a pre-flight validation failure that never reached SAM
- updated_at: timestamp

mcp_usage_daily (aggregate only)
- usage_date: date primary key
- tool_name: text
- caller_class: text, anonymous or authenticated
- calls, blocked: integer
- Primary key: usage_date plus tool_name plus caller_class. No per-caller rows beyond rate_limits, no argument logging.

## 6. MCP server design

Endpoint: POST /mcp, Streamable HTTP, protocol versions 2025-06-18 with negotiation down to 2025-03-26 and 2024-11-05, single JSON response per request, no SSE. GET, DELETE, PUT, PATCH return 405. Server name bidreceipt-mcp after rebrand. All tools read-only. No tool writes, purchases, submits, or messages anyone.

Every tool response carries: the independence disclaimer (BidReceipt wording, section 10), data_source (ledger, samgov, seed is retired, guidance), as_of date of the underlying pull, and sample bounds where ledger data is returned. Tool descriptions must never claim live or complete coverage the data does not have. The current search_opportunities description claims live federal, state, and subcontracting coverage; under BidReceipt it is rewritten to state exactly what the tool searches.

### 6.1 Tools

search_opportunities
- Purpose: find open federal solicitations. Two modes, labeled in the response: when SAMGOV_API_KEY is configured and quota remains, live SAM.gov Contract Opportunities search; otherwise, a clearly labeled ledger-and-guidance fallback that returns expiring contracts in the requested NAICS as recompete signals plus the official SAM.gov search link, and states that live solicitation search is not configured. It never returns stale seed solicitations as if open. The curated seed dataset is retired at rebrand.
- Inputs: keywords (string, max 200), naics (6-digit code or array, max 5), set_aside (string, max 60), state (2-letter), agency (string, max 200), posted_within_days (1 to 365), due_within_days (1 to 365), limit (default 10, clamped 1 to 50), include_expired (boolean, default false).
- Output per result: notice_id, title, agency, posted_date, response_deadline, naics, set_aside, place_of_performance as city and state only (ZIP stripped at the mapping layer), contract_type, detail_url to the official posting, summary. No points of contact. The current mapper returns contact name, title, email, and phone; that mapping is removed.
- Filtering honesty: filters applied after an upstream limit are disclosed as post-filters in code comments and, where they can cause false negatives (agency text, set-aside, due window), the upstream fetch size is raised within quota or the response notes the bound.

get_contractor
- Purpose: contractor receipt by UEI or name search. Returns legal name, UEI, city and state, awards in the current pull with amounts, agencies, NAICS codes, period and end dates, total within pull, contracts ending in the watch window, certifications_status with self-attested or not-verified labeling, exclusions_status (not_checked in v1 without a SAM key), as_of and sample bounds.
- Inputs: uei (12 characters) or name (string, max 120), limit for awards returned (default 20, max 50).
- A missing UEI returns a structured not-found with the sample bound stated: absence from a bounded sample is not evidence the contractor has no federal awards.

expiring_contracts
- Purpose: recompete watch. Awards in the ledger ending within a window.
- Inputs: naics (optional), agency (optional), ending_within_days (default 365, max 730) or ending_in_year, state (optional), limit (default 25, max 50).
- Output: award ID, recipient, UEI, amount, agency, NAICS, end date, city and state, plus the bounded-sample and verify-at-source labels. Sorted by end date ascending.

check_eligibility
- Purpose: evidence checklist for one solicitation and one firm profile. This is the legally sensitive tool and it ships only in the unknown-heavy form proven by checker v0.
- Inputs: solicitation facts as stated by the caller (naics, set_aside_type, offer_due_date), firm facts as stated by the caller (sam_registration_active_through, uei_matches, size_status_confirmed, certifications with sba_verified or self_attested basis, exclusions_checked, reps_and_certs_current, mandatory_attachments_identified, bonding_license_clearance_status), each an enum of meets, fails, unknown, or not_applicable. The tool does not fetch SAM entity data for anonymous callers and does not calculate size status.
- Output: per-item pass, fail, or unknown with the evidence basis echoed, headline verdict of fail on stated inputs, insufficient evidence, or no fail on checked items. Never a clean eligibility pass, never a legal determination. Always-unchecked list attached: size calculation with affiliates, limitations on subcontracting, responsibility determination, solicitation-specific clauses. Exclusions item is unknown unless the caller states a check with a date; the tool itself reports exclusions not checked in v1 when no SAM key is present. Self-attested certifications can produce at most unknown for a set-aside item that requires SBA verification.
- The same evaluation function backs the web checker and the MCP tool, unit-tested once.

get_guidance
- Purpose: free educational guidance with official links. Topics: sam-registration, naics-selection, rejection-reasons, first-bid-roadmap, set-aside-basics, plus bidreceipt-ledger (how to read the bounded sample) and evidence-packet (what the packet is and is not).
- Content rules: registration stated as free, APEX Accelerators and SBA free help named, no credential handling, no win or revenue claims, dated claims carry a verify-at-source note, not legal advice.

### 6.2 Protocol and validation hardening

- Request body size cap (for example 64 KB) enforced before JSON parsing completes; batch arrays capped (for example 10 requests) with each tools/call in a batch counted against rate limits individually.
- params and arguments must be plain objects; arrays, strings, and null where an object is required return JSON-RPC -32602.
- Strict input parsing: integers must be integers (no parseInt truncation of 1abc or 1.5), strings over max length are rejected rather than silently truncated where truncation would change meaning (notice_id, uei), NAICS validated as exactly 6 digits, state as 2 letters, dates as real calendar dates.
- Unknown tool and unknown method return clean JSON-RPC errors. Error messages never echo unbounded caller input; echoed values are length-capped.
- Discovery methods (initialize, ping, tools/list, notifications) are not counted against the tool cap but are covered by a separate coarse per-caller request limit so the endpoint cannot be used as a free amplification or probing surface.
- Responses set Cache-Control: no-store. No CORS wildcard; browser cross-origin use is not a v1 requirement, and any future CORS allowlist is explicit.

## 7. Rate limiting, anonymous cap, and SAM quota protection

### 7.1 Why the current cap fails

The current design counts in an in-process Map keyed by the first x-forwarded-for entry. On Railway that fails three ways: each instance and each restart resets or splits the budget, rotating proxy egress IPs give one caller many buckets, and a caller who can influence forwarded headers can mint fresh buckets at will. Blocked-hit counting in a second unbounded in-memory map adds a memory growth path. The audit document details the evidence. The fix is not a better in-memory map; it is shared persistent counting plus a global budget that does not depend on caller identity at all.

### 7.2 Persistent shared store design

- Store: rate_limits table in Neon Postgres, the same database the app already uses. No new vendor. Atomic upsert increment with returning count; allow when count is at or below cap.
- Caller identity: hashed, never raw. Identity inputs in priority order: authenticated Clerk user ID when present; otherwise a keyed hash (HMAC with a server-side secret env var, rotated quarterly) of the best available network identity. Network identity uses only proxy headers set by the hosting platform, taken from the trusted end of the chain as documented for Railway, never the caller-supplied first x-forwarded-for entry. Where the platform provides no trustworthy client IP, identity falls back to a coarse bucket and the global budget becomes the real control; the design must not pretend otherwise.
- Caps: anonymous 25 tool calls per UTC day per caller identity (MCP_DAILY_CAP env override to lower in an emergency, never to raise above a hard-coded ceiling without a code change); authenticated 200 per day per user; discovery methods 300 requests per day per identity; packet intake and checkout keep their own per-user limits on the same store.
- Global daily budget: a single rate_limits row per day for all anonymous MCP tool calls, default 2,000 per day, env-tunable down. This is the control that holds even when identity is fully rotatable: worst case anonymous load is bounded, database and SAM costs are bounded, and the failure mode is a clean cap-reached error with retry guidance, not an outage or a quota bonfire. Authenticated traffic has its own global budget so anonymous abuse cannot starve paying users.
- Fail behavior: if the rate limit store is unreachable, anonymous MCP fails closed with a temporary-error JSON-RPC response; authenticated ledger reads fail open only for cached public pages, never for SAM-backed calls. Failing open on anonymous tool calls would re-create the current defect during every database blip.
- Observability: mcp_usage_daily aggregates, blocked counts by tool and caller class, alert when global budget burn rate projects exhaustion before midday UTC. Logs carry tool name, caller class, and outcome, never raw IPs, never arguments, never UEIs or emails from arguments.

### 7.3 SAM quota protection

- Every SAM.gov API call, from any surface, first atomically increments sam_quota for the UTC date and proceeds only when used is at or below budget. Budget defaults: 0 with no SAMGOV_API_KEY (no calls attempted), at most 8 per day without an entity role (headroom under the 10 per day limit for operator manual checks), raised toward 800 per day only after the entity role and its 1,000 per day limit are confirmed in writing.
- Priority: paid packet verification calls outrank monitoring, which outranks MCP search. At the 10 per day tier, MCP search_opportunities does not spend SAM quota at all; it serves the labeled fallback. Anonymous traffic can never exhaust the quota a paying packet needs.
- Caching: SAM responses cached in Postgres keyed by normalized query hash with a short TTL for search (hours) and longer for entity and exclusion checks tied to a packet (the packet records the as-of timestamp). Cache hits do not spend quota. Negative results cache briefly to stop repeat probing.
- Circuit breaker: on SAM 429 or repeated 5xx, stop calling for a cooldown window, serve labeled fallback, and alert the operator. Never retry in a tight loop against a 10 per day budget.
- The API key travels only in server-side requests. It is never sent to the browser, never placed in a URL that is logged, and log lines that include request URLs must redact the api_key parameter. The current client builds the key into the query string; the rebuild keeps it server-side and adds redaction in any error path that prints a URL.

## 8. Auth, payments, packet intake, email

### 8.1 Auth: Clerk

- Clerk handles sign-in, sign-up, sessions. Middleware protects /dashboard and /admin; API routes additionally check auth server-side on every request and never trust client-supplied user IDs, roles, or tiers.
- Admin authorization: durable role in users.role, checked server-side per action, plus the ADMIN_EMAILS bootstrap allowlist. Hardening at rebrand: allowlist matches only a verified primary email address, role changes and money actions write an audit log row (actor, action, target, timestamp), and admin accounts require MFA in Clerk settings. Nobody can demote themselves, preserving at least one reachable admin.
- Ownership checks: every packet, subscription, watch, and profile query is scoped by the authenticated user ID in the query itself. IDs in URLs are never sufficient authorization.

### 8.2 Payments: Stripe test mode

- Stripe Checkout, hosted, so card data never touches the app. Packet: mode payment, $499.00, product name and description carry the flat fee and not-a-government-agency lines. Monitoring: mode subscription, $79.00 per month, clear renewal and cancellation terms shown before checkout, customer portal for cancel and payment method updates. The legacy no-auto-renewal acknowledgment does not apply to monitoring and must not be reused for it; subscription consent text is its own versioned acknowledgment.
- Prices are Stripe Price objects referenced by env-configured IDs per mode (test and live), not ad hoc price_data, so the amount charged is reviewable in the Stripe dashboard and cannot drift from the pricing page. Server still asserts the expected amount and currency on the completed session before granting anything.
- Checkout creation requires auth, a versioned acknowledgment, and an idempotency key derived from user plus packet intake or subscription intent, so double clicks and retries cannot create duplicate charges. Success URL lands on a status page that reads fulfillment state from the database; it never claims activation before the webhook has processed.
- Webhook: signature verified against STRIPE_WEBHOOK_SECRET with the raw body, event logged to stripe_events before handling, idempotent handlers keyed by Stripe object IDs. Handled events: checkout.session.completed (grant only when payment_status is paid, amount and currency match expectation, metadata user and product match a pending intake or subscription intent), invoice.paid and invoice.payment_failed (subscription state), customer.subscription.updated and deleted, charge.refunded and refund.created (full versus partial distinguished; partial refund does not silently revoke a delivered packet without an operator decision), charge.dispute.created (flag for operator, access decision recorded).
- Test mode discipline: test keys only until the live decision in section 12. The app refuses to boot in production configuration with a mix of test and live keys, and the admin console banners the current Stripe mode on every money screen. Reconciliation sweep compares paid Stripe sessions and active subscriptions against packets and subscriptions tables and persists mismatch cases for operator resolution, extending the existing reconcile design.

### 8.3 Packet intake flow

1. Buyer signs in, completes intake (fields per bidreceipt/docs/week-4-checker-intake-pricing.md section 3): company legal name and UEI, solicitation number and official link, solicitation NAICS and set-aside as stated, due date and timezone, certifications claimed with SBA-verified or self-attested basis, SAM registration expiration as shown in SAM.gov, incumbent known or unknown with source, specific questions, contact details with delivery-only consent, acknowledgment that the packet is evidence, not legal advice, not an eligibility determination, no win guarantee, flat fee only. No SAM.gov or Login.gov credentials are ever requested; the form says so.
2. Server validation: required solicitation link, UEI format, and due date; https official link; NAICS 6 digits; length caps on every field; due dates under 5 business days flagged rush for operator accept or decline before payment is captured where feasible, otherwise immediate refund path stated.
3. Payment: Stripe Checkout for $499 tied to the intake row. Intake without payment expires and is purged on a retention schedule; it is not a lead list.
4. Fulfillment: operator queue in admin, status transitions with timestamps, human minutes tracked, packet produced from the evidence packet template, QA checklist (every requirement row has quoted text, status, and source; unknowns explicit; disclaimer present), delivery through the dashboard with an email notification. Delivery link is access-controlled to the owning user, not a public URL.
5. Refunds: operator-issued through Stripe with idempotency key, recorded on the packet row, access revoked only per the refund policy the attorney approves. Chargebacks flagged, evidence retained.

### 8.4 Email

Resend transactional email only: packet received, delivered, declined; subscription started, payment failed, canceled; monitoring alerts; purchase confirmations. Every template carries the independence disclosure, SAM registration is free where registration is mentioned, and a plain-text alternative. User-supplied strings interpolated into email HTML are escaped. Links are built from one configured app origin env var used consistently by checkout, email, sitemap, and robots; the current split between NEXT_PUBLIC_APP_URL and APP_URL is removed. When no provider is configured, sends are logged as skipped in notification_log and the UI never promises an email that cannot send. Marketing email is out of scope for v1; the legacy checklist lead flow either retires or keeps its consent versioning and unsubscribe handling intact.

## 9. Security and infosec design

### 9.1 Authorization

- Default deny. Public: ledger pages, checker, pricing, connect, llms.txt, legal, MCP read-only tools under caps. Authenticated: own packets, subscription, watches. Admin: role-checked server-side on page load and again inside every server action and admin API route.
- Cron endpoints require a secret header compared in constant time, with the secret required to be set; unset secret means the cron path is disabled, not open.
- No client-supplied role, tier, price, or ownership claims are ever read.

### 9.2 Input validation and output encoding

- Every API and MCP input validated server-side with explicit types, lengths, enums, and formats. Reject over-length and malformed input with a clean error; do not silently truncate identifiers.
- Solicitation and delivery URLs validated as https, stored as entered, rendered with rel noopener noreferrer. No server-side fetching of user-supplied URLs in v1, which removes the SSRF surface; if packet work later fetches solicitation pages, it goes through an allowlisted fetcher with private-address blocking, timeouts, and size caps, designed separately.
- React escaping for all rendered user and ledger strings; email HTML escaping for interpolated values; JSON responses via the framework serializer. Ledger descriptions from USAspending are treated as untrusted text.
- Request body size caps on all POST routes; JSON parse failures return 400 without stack traces.

### 9.3 Secrets and configuration

- All secrets in environment variables, never in the repo: Clerk keys, DATABASE_URL, Stripe keys and webhook secret, SAMGOV_API_KEY, RESEND_API_KEY, EMAIL_FROM, ADMIN_EMAILS, CRON_SECRET, rate-limit HMAC secret, MCP cap overrides. .env is gitignored; .env.example lists every variable with no values, including the ones the current example omits.
- Startup config check in production: required vars present, Stripe mode consistent, app origin is https and not localhost, SAM budget consistent with key presence. Fail loudly in logs and the admin banner rather than silently degrading money or quota paths.
- Secret rotation runbook: Stripe, Clerk, database, SAM key, cron and HMAC secrets, with the note that rotating the HMAC secret resets anonymous buckets, which the global budget absorbs.

### 9.4 Headers and transport

- HTTPS everywhere on Railway with HSTS. Existing headers kept and tightened: X-Content-Type-Options nosniff, X-Frame-Options SAMEORIGIN or frame-ancestors none for non-embeddable pages, Referrer-Policy strict-origin-when-cross-origin, Permissions-Policy denying camera, microphone, geolocation, and payment where unused.
- Content Security Policy moves from report-only to enforced after a validation pass against Clerk and Stripe flows, with report collection wired to a first-party endpoint or log sink so violations are seen before and after enforcement. unsafe-eval is removed if the framework allows; unsafe-inline is reduced with nonces where feasible.
- Cookies: Clerk session cookies with secure, httpOnly, and SameSite attributes as provided by Clerk; no first-party tracking cookies. Analytics stays first-party, server-side, no third-party trackers, with the 24 month retention prune actually scheduled.

### 9.5 Rate limiting and abuse

- Persistent limits per section 7 for MCP, plus per-user limits on checkout creation, packet intake, profile and watch writes, and per-identity limits on any public form (checklist or contact) with honeypot retained.
- Analytics page-view logging must not become a database write amplifier: sample or aggregate public page views, cap writes per identity, and never let analytics failure or slowness affect the page response.
- Admin money actions require confirmation UI, idempotency keys, and audit rows. Refund and revoke paths remain separated: money back only through Stripe-confirmed refunds, access revocation without payment intent never labeled a refund.

### 9.6 PII minimization and retention

- Ledger: city and state only. No points of contact, DUNS, street addresses, or ZIP codes stored or shown, including in MCP output and seed or fallback data.
- Packet intake: only fields the packet needs. Contact details for delivery only. No credentials, no SSN, no tax ID, no banking details, ever, with form copy saying so.
- Retention: unpaid intakes purged on schedule; delivered packets and payment records retained per attorney-approved policy for tax and dispute evidence; rate limit rows 35 days; analytics 24 months; notification log subjects and statuses only, no bodies.
- Privacy policy must describe what the code actually collects, including hashed rate-limit identities, MCP aggregate usage, and packet intake, before public launch. The current draft describes legacy collection and carries placeholders; it does not ship as-is.

### 9.7 Dependencies and supply chain

- Lockfile committed, dependency updates reviewed, no install scripts from untrusted sources, Node and Next versions pinned by the lockfile and Railway build. The Python pipeline uses only the standard library plus curl today; the ingest job keeps that footprint or pins any added dependency.

## 10. Legal guardrails

These are product requirements, enforced in copy, code, and review checklists. They are not legal advice; final wording is the attorney's.

- Independence: BidReceipt is an independent private service. Not a government agency, not affiliated with or endorsed by SAM.gov, USAspending, GSA, SBA, or any agency. No seals, no agency-like branding, no government-looking domain or email.
- SAM registration is free: stated on pricing, checker, guidance, packet intake, and any page that mentions registration. Free help named: sam.gov and APEX Accelerators. BidReceipt never charges for registration and never implies payment speeds it up.
- No credentials: never ask for, store, or use SAM.gov or Login.gov credentials. Intake, checker, MCP, and support flows all say so.
- No outcome claims: no earnings, win, award, revenue, or profit claims, no testimonials implying typical results, no win-rate statistics. Market-size statistics, if kept, carry source and date and the line that they do not describe what any business will win.
- Flat fees only: $499 packet and $79 per month monitoring are flat fees for evidence and alerts. No success fees, no contingent fees, no percentage of award, anywhere in pricing, contracts, or sales copy.
- Eligibility output is evidence: pass, fail, or unknown per requirement, unknown never rounds to pass, best headline is no fail on checked items, always-unchecked list attached, never a legal determination, not legal advice. Size status and affiliation are flagged as not calculated unless a qualified human does that work inside a packet with sources cited.
- Certifications: self-attested unless verified against SBA or the certifying source, labeled with basis and as-of date. A self-attested claim never satisfies a set-aside requirement in checker or packet output.
- Exclusions: not checked in v1 unless a SAM key is present and a check actually ran, in which case the check date and source are stated. Never imply a clear exclusions result that was not run.
- Data honesty: bounded sample labeled with bands and effective range, source and as-of on every ledger page and MCP ledger response, USAspending lag disclosed, official solicitation and amendments control, verify at source.
- Privacy surface: city and state only in ledger and MCP output, no points of contact, no DUNS, no street addresses.
- Legal pages, packet terms, refund policy, and subscription terms are attorney-reviewed before public deploy or live payments. Draft banners and placeholders are launch blockers, not decoration.

Canonical disclaimer for MCP and packet surfaces, to be attorney-approved:

BidReceipt is an independent private service, not a government agency and not affiliated with SAM.gov. SAM.gov registration is free at sam.gov. The official solicitation and its amendments control. This is evidence and information, not legal advice and not an eligibility determination. No registration approval, bid acceptance, award, or revenue is guaranteed. Fees are flat fees only; no success or contingent fees.

## 11. Threat model

| Threat | Surface | Impact | Mitigation in this design | Residual risk |
|---|---|---|---|---|
| Anonymous cap evasion by IP rotation or header spoofing | POST /mcp | Quota and cost exhaustion, abuse of free layer | Persistent shared counters, hashed identity from trusted proxy data only, global daily budget, authenticated tier separation | A distributed caller can still consume the global anonymous budget; failure is a clean cap error, monitored by burn-rate alerts |
| SAM quota exhaustion | search_opportunities, packet checks | Paid packet verification blocked for the day | sam_quota atomic budget, priority to paid work, MCP spends no SAM quota at the 10 per day tier, caching, circuit breaker | Operator manual SAM use outside the app is invisible to the counter; budget headroom covers it |
| Stale or seed data presented as live | MCP search, ledger pages | Users act on dead solicitations, trust and FTC risk | Seed retired, data_source and as_of on every response, labeled fallback, sample bounds rendered from pull metadata | USAspending lag remains; disclosed on every page |
| Eligibility output read as a determination | checker, check_eligibility, packet | User bids ineligible or skips a winnable bid, liability | Unknown-heavy design, no clean pass, always-unchecked list, evidence citations, disclaimer, attorney review | Users can still over-read a no-fail headline; copy testing and packet QA reduce it |
| Government affiliation confusion | brand, pricing, email, connector listing | FTC and reputational harm | Independence disclosure on every surface, free registration line, no seals or agency-like naming, attorney clearance of name and domain | Third-party listings can paraphrase badly; listing copy reviewed before submission |
| Credential phishing by impersonators | intake, support, email | Users hand SAM credentials to a scammer | Never-ask rule stated at every collection point, verified sending domain, SPF, DKIM, DMARC | Impersonation cannot be fully prevented; reporting path published |
| Payment fraud and chargebacks | Stripe Checkout | Revenue loss, access disputes | Hosted checkout, webhook verification, amount assertion, acknowledgment audit, reconciliation, dispute flagging | Friendly fraud remains; evidence retention is the defense |
| Webhook spoofing or replay | /api/webhooks/stripe | Free packets or subscriptions | Signature verification on raw body, event log idempotency, amount and metadata assertion | Stripe secret compromise; rotation runbook |
| Admin account takeover | /admin, money actions | Refunds, role grants, data exposure | Clerk MFA, verified-email allowlist, per-action role checks, audit log, self-demotion block | Single-operator concentration; break-glass procedure documented |
| IDOR on packets and subscriptions | dashboard APIs | Other customers packet and billing data exposed | Ownership scoping in every query, server-side auth, tests for cross-user access | New routes must follow the pattern; merge bar checklist covers it |
| Stored HTML injection via intake fields | email templates, admin views | Script or phishing content in email or admin | Escaping in email HTML, React escaping, length caps, URL validation | Email client rendering variance; plain-text alternative included |
| SSRF through solicitation URLs | intake, future fetchers | Internal network probing | No server-side fetch of user URLs in v1; future fetcher allowlisted with private-address blocking | Operator manually opening links; browser hygiene |
| Database write amplification | analytics, rate limits, MCP | Cost and availability | Aggregate analytics, capped writes, atomic counters, global budgets, cached ledger pages | Legitimate traffic spike still costs; Railway and Neon limits monitored |
| PII over-collection | ledger ingest, MCP mapping, intake | Privacy harm, policy mismatch | Field allowlist at ingest, city and state only, contact mapping removed, retention schedules | Upstream source changes fields; ingest validation rejects unexpected shape |
| Supply chain compromise | npm and Python dependencies | Full app compromise | Lockfile, reviewed updates, minimal pipeline dependencies | Zero-day in framework or auth provider; patch cadence |

## 12. Test plan

Unit tests:
- Eligibility evaluation: any fail gives fail headline, any unknown without fail gives insufficient evidence, all meets or not-applicable gives no fail on checked items and never a pass string, self-attested certification cannot satisfy an SBA-required item, exclusions unknown without a stated check.
- Rate limit logic against a test database: atomic increment allows exactly the cap under concurrent calls, window rollover resets, global budget blocks after exhaustion, hashed identity never stores raw IP.
- SAM quota: budget 0 blocks all calls, increment-before-call, cache hit spends no quota, 429 opens the circuit breaker.
- Input validation: NAICS, state, UEI, dates, integer strictness, body size and batch caps, object-shape enforcement for MCP params.
- Money: amount and currency assertion on webhook sessions, partial versus full refund handling, subscription state transitions.

Integration tests:
- MCP protocol: initialize negotiation, tools/list shape, each tool happy path and invalid params, disclaimer and as_of present in every response, cap error shape, batch counting.
- Ledger ingest: fixture pull publishes, failed validation does not publish, superseded awards keep resolving, sample logic rendered from pull metadata, data quality flags surface on award pages.
- Packet flow in Stripe test mode: intake, checkout, webhook grant, delivery, refund, reconciliation mismatch creation and resolution.
- Subscription flow in Stripe test mode: subscribe, invoice paid, payment failed, portal cancel, period-end entitlement loss.
- Authz: cross-user packet and subscription access denied, non-admin admin actions denied, cron secret required and constant-time compared, allowlist requires verified primary email.

Manual and review checks before merge:
- Copy sweep: zero em dashes and en dashes in user-facing text and docs, no win or earnings claims, flat fee and free registration lines present, disclaimer present on ledger, checker, pricing, packet, MCP, and email surfaces.
- Data honesty check: page counts, effective range, and sample logic match data-quality.json for the published pull; README facts regenerated or corrected.
- Accessibility and mobile pass on ledger, checker, pricing, and intake.
- Load sanity: cached ledger page response under repeat hits, MCP cap behavior under parallel calls from rotating identities against the global budget.

## 13. Merge bar checklist

A change merges to the BidReceipt line only when all applicable boxes hold:

- [ ] No src/ behavior change rides along with docs-only work, and no docs claim behavior the code does not have.
- [ ] Legal guardrails section 10 checked against every new or changed user-facing string.
- [ ] Eligibility logic still cannot produce a clean pass; unknown never rounds to pass; exclusions and certification labels accurate.
- [ ] Ledger and MCP responses carry source, as_of, and sample bounds; no points of contact, DUNS, street addresses, or ZIP codes added to any surface.
- [ ] Rate limits and SAM quota use the persistent store; no new in-process counters for abuse control.
- [ ] New API routes check auth and ownership server-side; new admin actions check role and write audit rows.
- [ ] Stripe changes tested in test mode end to end, webhook idempotency proven by redelivery test.
- [ ] Secrets only via env vars; .env.example updated; no keys, tokens, or raw IPs in logs or fixtures.
- [ ] Tests for changed logic added and passing; typecheck and build pass.
- [ ] Zero em dashes and en dashes in changed docs and copy.
- [ ] Untracked connector files (src/app/mcp, src/lib/connector, src/app/connect, src/app/llms.txt, connectors/) are either intentionally added with review or intentionally left out; nothing ships by accident through a blanket add.

## 14. Deploy plan

No deploy yet. Sequence when Akram gives the go, per step:

1. Preview: Railway preview environment from the branch, separate Neon branch database, Clerk test instance, Stripe test keys, SAMGOV_API_KEY absent first (prove the no-key product), then present with budget 8 if a key exists. Preview is not indexed: robots disallow all or platform-level protection, no sitemap submission, no connector listing pointing at preview.
2. Data load: run ingest against the preview database from the current awards.json, verify counts and effective range against data-quality.json, spot-check contractor, NAICS, agency, and award pages against the static prototype.
3. Abuse verification on preview: parallel anonymous MCP calls from rotating identities hit the global budget cleanly; per-identity cap holds across restarts and instances; SAM quota counter blocks at budget.
4. Money verification on preview: full packet and subscription flows in Stripe test mode, webhook redelivery, refund, reconciliation.
5. Production: only after domain purchase and attorney clearance, legal pages finalized with placeholders replaced, Stripe live keys decision made explicitly, production Neon database, Clerk production instance, verified email domain, app origin set to the cleared https domain, sitemap regenerated with absolute URLs, monitoring and alerting on webhook failures, quota burn, and cap exhaustion.
6. Connector listing update only after production MCP behavior matches the listing copy exactly, including tool list, caps, and disclaimer.
7. Rollback: previous Railway deployment retained, database migrations backward-compatible for one release, ledger pages can fall back to last published pull, Stripe live mode can be disabled by removing live keys and reverting to test configuration without code change.

## 15. Open decisions and blockers

- Domain: purchase and clearance are Akram's lane. Blocks public deploy, sitemap submission, email domain verification, and connector listing URLs. The current hardcoded Railway URL in connect and llms.txt surfaces must become configuration before any rename.
- Attorney clearance: name and trademark review for BidReceipt, legal pages, packet terms, refund policy, subscription terms, disclaimer wording, and the eligibility evidence framing. Blocks public deploy and live payments. Draft banners stay until cleared.
- SAM entity role: whether to pursue the entity role that raises the SAM API limit from 10 to 1,000 requests per day. Blocks exclusions and entity freshness at scale. Product ships without a key; with a key and no role, quota design keeps SAM spend for paid packet verification only.
- Stripe live keys: explicit decision to move from test to live, with business, tax, and payout setup complete. Blocks real revenue. Test mode until then.
- Legacy ContractReady disposition: retire, keep for existing purchasers, or migrate. Blocks final navigation, pricing, and schema cleanup. Existing tier names and prices conflict with the $499 packet and $79 monitoring offer and cannot both be the storefront.
- Packet delivery format and storage: document format, access-controlled storage location, retention period. Blocks intake build completion.
- Monitoring scope at $79: which alerts are real on day one given USAspending lag and SAM quota, so the subscription never promises freshness the data cannot support.
- Connector submission timing: no submission or resubmission until the anonymous cap fix is live and verified, per the week 2 to 12 plan.
