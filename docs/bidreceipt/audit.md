# BidReceipt rebuild audit of existing code

Scope: read-only audit on branch bidreceipt-ledger-v1, 2026-12-22. Files read in full unless noted: src/app/mcp/route.ts, src/lib/ratelimit.ts, all src/app/api/**/route.ts, src/middleware.ts, src/lib/admin.ts, src/lib/connector/types.ts, samgov.ts, opportunities.ts, guidance.ts, seed-opportunities.ts (head only, 80 of about 1,026 lines), src/lib/tiers.ts, stripe.ts, access.ts, email.ts, db.ts, ack.ts, consent.ts, bidkits.ts, analytics.ts, reconcile.ts, matching.ts, src/db/schema.ts, next.config.mjs, .env.example, ENV_TEMPLATE.md, README.md, layout, header, footer, home, pricing, PricingCards, faq, how-it-works, free-checklist, ChecklistForm, connect page, llms.txt route, robots, sitemap, legal terms, privacy, refunds, admin page, dashboard page, bid-kits page and form, opportunities and directory pages, templates page and viewer, learn page, content/index.ts, connectors/muse/SUBMISSION.md, connectors/muse/test-harness/run.mjs, bidreceipt/README.md, pull.py, data-quality.json, and bidreceipt docs. Lesson content files under src/content/ were not read line by line; they are treated as one bulk rebrand and retirement decision. No code was run, no tests were executed, no live endpoint was called. Line numbers are from the files as read; ranges are given where a finding spans a block.

Severity scale: critical blocks launch or money or trust, high must fix before public BidReceipt deploy, medium fix in the rebuild, low cleanup.

## 1. Top findings

1. Critical: the anonymous MCP cap is ineffective by construction. In-process counters, trusted forwarded IP, rotating proxy IPs on Railway. This is the known issue, confirmed in code.
2. Critical: legal pages are drafts with placeholders while checkout code can take payment. The storefront and the legal state contradict each other.
3. Critical for the rebrand: the product in code is still ContractReady end to end, including pricing tiers that conflict with the $499 packet and $79 monitoring offer. There is no BidReceipt pricing, packet intake, subscription, ledger route, get_contractor, expiring_contracts, or check_eligibility tool in src/ yet.
4. High: MCP output violates BidReceipt data guardrails. Points of contact with email and phone, and ZIP codes, are mapped and returned.
5. High: SAM.gov quota is unprotected. Every search and detail call can spend from a 10 per day budget, anonymous traffic included, with silent fallback to stale seed data.
6. High: Stripe webhook grants access without verifying payment_status, amount, currency, or mode, and treats any refund event as a full revocation.
7. High: seed opportunity data is stale (verified 2026-09-18) while tool and listing copy claim live coverage. Search filters expired items, detail lookup does not.
8. Medium: admin allowlist trusts the first email address on the Clerk user without a verified or primary check in code, and admin money and role actions have no audit log.
9. Medium: email HTML interpolates user-supplied titles unescaped, and email links use a different env var than checkout, so links can be broken in production.
10. Medium: configuration drift. .env.example omits variables the code reads, app origin falls back to localhost, and the Railway production URL is hard-coded in connector surfaces.

## 2. Untracked connector files

Per git status at audit start, these paths are untracked on this branch:

- src/app/mcp/ (the MCP endpoint)
- src/lib/connector/ (types, samgov, opportunities, guidance, seed-opportunities)
- src/app/connect/ (connector documentation page)
- src/app/llms.txt/ (agent discovery route)
- connectors/ (connectors/muse/SUBMISSION.md and connectors/muse/test-harness/run.mjs)

Risk: a blanket add ships the whole connector, including stale seed data, hard-coded production URLs, and the ineffective cap, without review. A careless cleanup deletes the only copy. Recommendation: decide explicitly per path, add with review or move to a named holding location, and record the decision in the merge bar checklist. The submission packet in connectors/muse/SUBMISSION.md states the packet is ready and the owner must submit; that conflicts with the week 2 to 12 plan rule that the connector cap fix comes before any submission. Do not submit from that packet as-is.

Also present in the repo root: a .env file. It is covered by .gitignore and was not read for this audit. Confirm it has never been committed and rotate anything in it if there is doubt.

## 3. Security gaps

### 3.1 Critical: anonymous MCP cap does not hold

Evidence: src/lib/ratelimit.ts:1-13 states counters live in the server instance only. src/lib/ratelimit.ts, clientIp function at the end of the file, returns the first x-forwarded-for entry. src/app/mcp/route.ts:1-16 documents 25 anonymous calls per day per IP, and the tools/call branch of handleOne applies checkRateLimit with key mcp plus client IP. src/app/mcp/route.ts also keeps blockedHits in an unbounded in-memory Map.

Failure modes, all consistent with the known Railway behavior: multiple instances each grant 25, restarts reset the budget, rotating proxy egress IPs give one caller many buckets, and a caller able to influence forwarded headers mints fresh buckets. The same in-memory limiter backs checkout, bid kits, free checklist, opportunity profile, and readiness limits, so those limits are also per-instance friction, not controls. Blocked-hit and bucket maps grow with distinct keys; the sweep in ratelimit.ts only removes expired buckets and only when size exceeds 5,000, so a flood of fresh keys inside one window grows memory.

Fix: persistent shared store in Postgres with atomic increment, hashed caller identity from trusted proxy data only, global daily anonymous budget, authenticated tier separation, fail closed for anonymous tool calls when the store is down. Design in architecture.md section 7.

### 3.2 High: no request size or batch limits on MCP, weak argument shape checks

Evidence: src/app/mcp/route.ts POST handler parses req.json with no body size cap and iterates an unbounded array of JSON-RPC requests. Each tools/call is counted, which is correct, but a single HTTP request can carry an arbitrary number of calls and arbitrary payload size. In handleOne, params.arguments is cast to a record without verifying it is a plain object. parsePositiveInt accepts strings like 1abc through parseInt truncation. STR silently truncates strings at 200 characters, including notice_id, which can turn one identifier into another. Discovery methods are unlimited.

Fix: body size cap, batch cap, plain-object enforcement, strict integer parsing, reject over-length identifiers, coarse limit on discovery methods.

### 3.3 High: points of contact and ZIP codes returned by MCP

Evidence: src/lib/connector/samgov.ts mapOpp builds contacts from pointOfContact fullName, title, email, and phone, and pop includes placeOfPerformance zip. src/lib/connector/types.ts OpportunityDetail carries contacts and place_of_performance. src/app/mcp/route.ts get_opportunity_details description advertises contacts. Seed records also carry place_of_performance with ZIP, for example src/lib/connector/seed-opportunities.ts first records.

BidReceipt guardrail is city and state only, no points of contact. Fix: strip contacts and ZIP at the mapping layer, remove contacts from the type and tool description, and add a test that fails if either reappears.

### 3.4 High: SAM quota unprotected, key in query string

Evidence: src/lib/connector/samgov.ts samFetch appends api_key as a query parameter and is called by samgovSearch and samgovGetDetail with no quota counter, no cache, and no circuit breaker. src/lib/connector/opportunities.ts calls live SAM on every search and detail request when SAMGOV_API_KEY is set.

At 10 requests per day without an entity role, anonymous MCP traffic can exhaust the budget before any paid packet verification. Query-string keys also leak into any log, error report, or proxy trace that records URLs. Fix: sam_quota atomic budget with paid-work priority, response caching, 429 circuit breaker, URL redaction in logs, MCP spends no SAM quota at the low tier. Design in architecture.md section 7.3.

### 3.5 High: silent fallback to stale seed data

Evidence: src/lib/connector/opportunities.ts searchOpportunities catches SAM errors, logs, and falls through to seed results; getOpportunityDetail falls back to seed when SAM returns no hit or errors. The response does name data_source as seed, which is honest, but src/app/mcp/route.ts tool description and src/app/connect/page.tsx and src/app/llms.txt/route.ts claim live federal, state, and subcontracting opportunities. Seed records carry last_verified_at 2026-09-18 per seed-opportunities.ts header and records. Search drops past-deadline items; getOpportunityDetail applies no staleness check, so an expired seed item can be returned in full detail.

Fix: retire the seed dataset at rebrand, rewrite tool and listing copy to state actual coverage, label fallback mode in the response headline and not only in a field, apply staleness rules to detail as well as search.

### 3.6 Medium: admin allowlist and missing audit trail

Evidence: src/lib/admin.ts getAdmin takes currentUser emailAddresses[0] and compares it to ADMIN_EMAILS, with no check in code that the address is verified or primary. The durable role path fails closed on database error, which is good. src/app/admin/page.tsx server actions setUserRole, grantReconcileAccess, issueRefund, and revokePurchaseAccess check getAdmin on every action, which is good, but none writes an audit record of actor, action, and target. Refund uses a Stripe idempotency key, which is good. There is no MFA requirement visible in code; that is a Clerk dashboard setting and could not be verified from the repo.

Fix: verified primary email for allowlist, audit log table for role and money actions, confirm MFA in Clerk, keep self-demotion block.

### 3.7 Medium: cron secret handling

Evidence: src/app/api/admin/reconcile/route.ts compares x-cron-secret to CRON_SECRET with plain string inequality, no constant-time compare, no rate limit. If CRON_SECRET is unset, a supplied secret cannot match, so the path fails closed. Good. Fix: timingSafeEqual, require the secret to be set for the cron path, add the persistent limiter.

### 3.8 Medium: email HTML injection and broken link origin

Evidence: src/lib/email.ts bidKitReceivedEmail, bidKitStatusEmail, and bidKitDeliveredEmail interpolate title and status into HTML without escaping. Title is user-supplied through src/app/api/bid-kits/route.ts with a 200 character cap but no HTML stripping. The recipient is the requesting user, which limits blast radius, but the same pattern in packet email would reach buyers and possibly operators. Separately, email templates build links from process.env.APP_URL while src/lib/stripe.ts APP_URL reads NEXT_PUBLIC_APP_URL with a localhost fallback, and .env.example documents only NEXT_PUBLIC_APP_URL. In a deployment that follows .env.example, email links render with an empty origin.

Fix: escape every interpolated value, one configured app origin used by checkout, email, sitemap, and robots, startup check that it is https and not localhost in production.

### 3.9 Medium: CSP report-only, analytics write amplification

Evidence: next.config.mjs sets Content-Security-Policy-Report-Only with unsafe-inline and unsafe-eval, img-src https:, and no report endpoint, so violations go nowhere. Other headers are solid: nosniff, SAMEORIGIN framing, referrer policy, permissions policy, HSTS, poweredByHeader off. src/lib/analytics.ts logEvent is called during page render on home, pricing, faq, how-it-works, free-checklist, legal, templates, and learn pages, one database insert per view, fire-and-forget, no sampling or per-identity cap. Bots and crawlers convert directly into database writes and cost.

Fix: enforce CSP after Clerk and Stripe validation with a report sink, aggregate or sample public page-view analytics, cap writes.

### 3.10 Medium: state-changing API routes rely on cookie auth without explicit CSRF defense in code

Evidence: src/app/api/checkout/route.ts, bid-kits, opportunity-profile, readiness, progress, and templates/download authenticate with Clerk cookies and mutate state, with no origin check or CSRF token in the route code. Clerk cookie SameSite behavior may mitigate cross-site POST, but that could not be verified from the repo, and same-site subdomain risk remains a design question. Admin server actions get Next.js built-in origin checking; API routes do not get the same guarantee by default.

Fix: verify Clerk cookie attributes in the deployed configuration, add an origin or custom-header check for cookie-authenticated mutations, document the decision.

### 3.11 Low: information and hygiene items

- src/app/api/checkout/route.ts and other routes log full error objects; ensure Stripe and database errors cannot carry secrets or PII into log retention.
- src/lib/connector/opportunities.ts matchesState can false-positive on agency or title text containing a state code pattern; acceptable for seed filtering, not for evidence output.
- src/lib/matching.ts builds SAM.gov search URLs with keyword tags; fine as outbound links, but the SUBNet link points at sba.gov root with instructions to search, which reads as a broken deep link.
- package.json has no test, lint, or typecheck script. There is no test suite in the repo as read. The MCP test harness in connectors/muse/test-harness/run.mjs tests a live endpoint and mirrors the rate limiter locally; it does not test the deployed limiter, and its expected disclaimer and tool list are ContractReady v1.
- .gitignore covers .env and .env*.local but not other env file spellings; .env.example is safe to commit and contains no values.

## 4. Broken and contradictory flows

### 4.1 Critical: draft legal pages versus live-capable checkout

Evidence: src/app/legal/terms/page.tsx, privacy/page.tsx, and refunds/page.tsx each banner Draft, requires attorney review, not in effect, no payments being accepted, with placeholders for effective date, company legal name, state, county, contact email, and refund processing days. src/app/pricing/page.tsx and PricingCards offer paid checkout, and src/app/api/checkout/route.ts creates real Stripe sessions with whatever key is configured. Nothing in code prevents live keys from taking money under draft terms. README.md says do not remove banners until attorney review; ENV_TEMPLATE.md going-live steps repeat that. The control is procedural only.

Fix: hard gate in code or deployment config, test keys only until attorney clearance is recorded, startup refusal on mixed or unexpected Stripe mode.

### 4.2 High: Stripe webhook fulfillment gaps

Evidence: src/app/api/webhooks/stripe/route.ts verifies the signature with the raw body and logs events for idempotency, both good. On checkout.session.completed it checks metadata userId and tier validity, then grants. It does not check payment_status, amount_total against the tier price, currency, or livemode against the configured mode. A completed session with unpaid async payment, a tampered amount, or a test-mode event against a live deployment would still grant. amountCents falls back to the tier price when amount_total is null, which can record money that was never confirmed. Refund handling marks the purchase refunded on charge.refunded or refund.created with no partial-versus-full distinction, revoking access on a partial refund. Unhandled event types are marked processed, which will silently swallow subscription events the $79 monitoring product depends on. Duplicate delivery is safe for the purchase row through the session unique constraint, but confirmation email and analytics repeat.

Fix: assert payment_status paid, amount, currency, mode, and metadata against a pending order; distinguish partial refunds; handle subscription lifecycle events explicitly; make email and analytics idempotent per event.

### 4.3 High: checkout has no idempotency and success page overclaims

Evidence: src/app/api/checkout/route.ts creates a session with inline price_data and no idempotency key; double submit creates multiple sessions. success_url goes to /dashboard?purchase=success, and src/app/dashboard/page.tsx renders Payment successful, your plan is active based only on the query parameter, before any webhook proof. A user who pays and lands before the webhook sees a tier that may still read free, with copy claiming active. APP_URL fallback to localhost in src/lib/stripe.ts breaks redirects and sitemap and robots origins if NEXT_PUBLIC_APP_URL is unset in production.

Fix: idempotency key per user and intent, Stripe Price objects by env ID, success page reads fulfillment state and says confirming until the webhook lands, production origin startup check.

### 4.4 High: pricing and product mismatch with BidReceipt

Evidence: src/lib/tiers.ts defines free, starter $39.99, bidkit $79.99, growth $149, pro $499.99, allaccess $1,499, all one-time with 12 or 24 month terms and bid kit allowances. src/lib/ack.ts acknowledgment says one-time payment, no subscription, no automatic renewal. There is no $499 evidence packet, no $79 per month subscription, no packet intake, and no subscription table or portal flow in src/. The $499.99 Annual Pro price sitting next to a future $499 packet invites buyer confusion.

Fix: legacy disposition decision, then BidReceipt pricing, packet intake, subscription checkout with its own renewal consent, and removal of legacy tiers from the storefront.

### 4.5 Medium: bid kit allowance race and refund evidence gaps

Evidence: src/app/api/bid-kits/route.ts checks allowance, logs the event, then inserts the request, with no transaction or unique constraint tying consumption to allowance. Parallel requests can overspend a kit allowance. src/components/dashboard/TemplateViewer.tsx fires the download log fetch without awaiting and downloads regardless; the refund policy in src/app/legal/refunds/page.tsx denies refunds after any template download, so the evidence record can miss the very download that decides a refund. Copy to clipboard is not logged at all.

Fix: consume allowance atomically in one transaction, await or server-gate the download, align refund evidence with what the code can prove.

### 4.6 Medium: opportunity matching promises versus mechanics

Evidence: src/app/dashboard/opportunities/page.tsx promises a tailored search pack matched to NAICS, certifications, and services. src/lib/matching.ts builds keyword-tag search URLs from keywords and NAICS codes only; certifications and state from the profile do not affect the links. The directory and profile exist, but matching quality is link generation. For BidReceipt this surface is legacy; if any of it survives, copy must match mechanics.

### 4.7 Medium: data documentation drift in bidreceipt/

Evidence: bidreceipt/data/data-quality.json records 2,000 awards, minimum $219,321.58, median $1,627,915.50, 1 end-before-start, 1,228 already ended, 46 missing city or state, offline_regeneration false. bidreceipt/README.md and bidreceipt/docs/week-2-12-plan.md still describe the earlier top-by-amount pull, effective floor $2,977,214, banded pull not yet run, and different data quality counts. The task context and the data agree on the banded pull with floor $219,322; the docs are stale. Anyone building pages or copy from the README will publish wrong sample claims.

Fix: regenerate README facts from data-quality.json and awards.json sample_logic in the same change as every pull, and treat the JSON as source of truth.

### 4.8 Low: sitemap, robots, and discovery drift

Evidence: src/app/sitemap.ts lists eight marketing routes, excludes /connect and any ledger routes, and sets lastModified to now on every request. src/app/robots.ts disallows dashboard, admin, and api, which is right, but the sitemap origin depends on the same localhost-fallback APP_URL. src/app/connect/page.tsx and src/app/llms.txt/route.ts hard-code https://contractready-production-631d.up.railway.app. None of this survives a domain move without edits in code.

## 5. Rebrand points: ContractReady user-facing occurrences by file

Method note: occurrences below are from files read for this audit. src/content/ lesson files and remaining dashboard components were not read line by line, so this list is the confirmed floor, not a proven-complete inventory. Before merge, run a full text search for ContractReady, contractready, getcontractready, and contract-ready across the repo and reconcile against this list. That search is a merge bar item in architecture.md.

Global chrome and metadata:
- src/app/layout.tsx: title ContractReady, From zero to contract-ready, description with sells the shortcut.
- src/components/Header.tsx: wordmark ContractReady.
- src/components/Footer.tsx: wordmark, tagline, disclosure naming ContractReady, copyright line.
- package.json: name contractready (not user-facing, rename for hygiene).

Marketing pages:
- src/app/page.tsx: metadata, hero, tier teasers with legacy prices, trust section naming ContractReady, market statistics.
- src/app/pricing/page.tsx: metadata with legacy prices, plan rules, bid kit definition, checkout acknowledgment quote that differs from src/lib/ack.ts ACK_TEXT, disclosure.
- src/components/marketing/PricingCards.tsx: legacy plan features, Starter Pack copy, acknowledgment box.
- src/app/faq/page.tsx: metadata title, answers describing plans and bid kits.
- src/app/how-it-works/page.tsx: metadata title, stage copy describing plans and bid kits.
- src/app/free-checklist/page.tsx: metadata title.
- src/components/marketing/ChecklistForm.tsx: Starter Pack upsell with legacy price.

Legal and consent:
- src/app/legal/terms/page.tsx, privacy/page.tsx, refunds/page.tsx: full ContractReady legal drafts with placeholders.
- src/lib/ack.ts: ACK_TEXT naming ContractReady and one-time no-renewal terms, ACK_VERSION 2026-09-18-v1.
- src/lib/consent.ts: lead consent version only, no brand string.

Email:
- src/lib/email.ts: DISCLOSURE, welcome, purchase confirmation, checklist, and bid kit templates, subjects naming ContractReady, example sending domain hello@getcontractready.com in the header comment.

Commerce:
- src/lib/tiers.ts: tier names, taglines, prices, calls to action.
- src/app/api/checkout/route.ts: Stripe product name ContractReady plus tier name, tier tagline as description. This is what appears on Stripe checkout and receipts.
- src/app/dashboard/page.tsx: welcome copy, readiness score, bid kit counts, fallback plan name ContractReady.
- src/app/dashboard/bid-kits/page.tsx: bid kit plan price copy.
- src/app/dashboard/opportunities/page.tsx and directory/page.tsx: metadata titles naming ContractReady, plan-gating copy.
- src/app/dashboard/templates/page.tsx: metadata title naming ContractReady.
- src/content/ (free, starter, bidkit, growth, pro, allaccess, outlines, templates, opportunity-directory, CONTENT_NOTES): lesson and template library, bulk decision, not itemized here.
- public/ checklist PDF and walkthrough videos referenced from dashboard and checklist flows: asset-level rebrand or retirement, contents not audited.

Connector surfaces (untracked):
- src/app/mcp/route.ts: header comment, serverInfo name contractready-mcp, tool descriptions claiming live state and subcontracting coverage and contacts.
- src/lib/connector/types.ts: CONNECTOR_DISCLAIMER, CONNECTOR_TAGLINE, CONNECTOR_DESCRIPTION, all ContractReady.
- src/lib/connector/guidance.ts: guidance content, no brand string in the bodies as read, but topics and framing are legacy product.
- src/app/connect/page.tsx: title, heading, description, hard-coded Railway URL, rate limit claim of 25 per day per IP, disclaimer.
- src/app/llms.txt/route.ts: full ContractReady agent description, hard-coded Railway URL, rate limit claim.
- connectors/muse/SUBMISSION.md: entire submission packet, product name, company, website, endpoint, attestations quoting the old disclaimer and the ineffective cap.
- connectors/muse/test-harness/run.mjs: default base URL, expected disclaimer string, expected three-tool list.

Docs and config:
- README.md: ContractReady platform description, deploy steps naming getcontractready.com, product rules.
- ENV_TEMPLATE.md: title, planned domain getcontractready.com, email domain example.
- .env.example: no brand string, but missing variables listed in section 6.

## 6. Configuration gaps

Evidence: .env.example documents Clerk, Neon, Stripe, and NEXT_PUBLIC_APP_URL only. Code also reads ADMIN_EMAILS (src/lib/admin.ts), RESEND_API_KEY and EMAIL_FROM (src/lib/email.ts), CRON_SECRET (src/app/api/admin/reconcile/route.ts), SAMGOV_API_KEY (src/lib/connector/samgov.ts), MCP_DAILY_CAP (src/app/mcp/route.ts), and APP_URL (src/lib/email.ts). ENV_TEMPLATE.md covers Resend, email from, and cron, but not admin emails, SAM key, or MCP cap. A deployment built from the example file silently loses admin bootstrap, email, scheduled reconciliation, and cap override, and email links break per section 3.8.

Fix: one env inventory in .env.example with every variable, purpose, and required-when note, plus the production startup check in architecture.md section 9.3.

## 7. What is already sound

Credit where due, verified in code as read:

- Stripe webhook signature verification on the raw body, event log idempotency, retriable failure responses, and reconciliation with persisted cases (src/app/api/webhooks/stripe/route.ts, src/lib/reconcile.ts).
- Admin checks inside every server action, self-demotion block, refund only after Stripe confirmation, revoke-versus-refund separation with idempotency key (src/app/admin/page.tsx).
- Server-side auth on API routes, ownership scoping by user ID in queries, tier checks server-side for lessons, templates, progress, and bid kits.
- Input validation in several routes: bid kit title, URL protocol, and real calendar date checks (src/lib/bidkits.ts), opportunity profile NAICS, state, and keyword limits, readiness status enum, free checklist email validation plus honeypot.
- MCP input validation for NAICS and state, JSON-RPC error shapes, protocol negotiation, POST-only with 405s, disclaimer attached to every tool response, data_source named in responses.
- Guidance content states registration is free, names APEX Accelerators and SBA, warns against credential sharing, and makes no win claims (src/lib/connector/guidance.ts). Dated or specific claims inside it still need fact-checking before republication under BidReceipt.
- Security headers beyond CSP, first-party analytics with a stated 24 month retention prune, notification log without bodies, acknowledgment and consent versioning stored with purchases and leads.
- bidreceipt/pull.py field allowlist, dedupe, flag-don't-drop data quality, offline sample-logic preservation, and disclaimer footer design. The pipeline is the strongest part of the rebuild base.

## 8. Recommended fix order

1. Freeze external claims: do not submit the connector packet, do not point listings at the current cap claim, keep Stripe in test mode.
2. Decide legacy disposition and rebrand scope, then run the full brand text search and reconcile with section 5.
3. Land the persistent rate limit and global budget, SAM quota guard, contacts and ZIP removal, seed retirement, and tool copy rewrite as one MCP change with tests.
4. Harden Stripe webhook assertions, checkout idempotency and Price objects, success page state, and env inventory with startup checks.
5. Build BidReceipt surfaces: ledger routes from the database, checker shared logic, packet intake and queue, subscription monitoring, admin audit log.
6. Attorney review of name, legal pages, packet and subscription terms, and disclaimer; domain purchase and clearance; then preview deploy and abuse verification per architecture.md section 14.
