# Determinism audit: BidReceipt (contractready, bidreceipt-ledger-v1, e1a5417)

Date: 2026-12-23. Read-only audit. No code changed.

## Method and bias control

Three slices read in full: (1) eligibility, ledger, connector, MCP, checker;
(2) content, readiness, matching, bidkits, sla, email, learn/dashboard;
(3) API routes, ratelimit, tiers, access, stripe, reconcile, admin, ack,
consent, analytics, schema, middleware, packet page. About 18,600 lines of
src, of which src/content is 5,696 lines (91 lessons, 7 templates, directory).

Bias control, stated plainly: the auditor is biased toward deterministic
rewrites. So a MAKE-DETERMINISTIC verdict below is only issued where
correctness, safety, money, legal exposure, security, reproducibility, or
scale actually requires it. Where determinism would merely be tidier, the
verdict is KEEP or SIMPLIFY-TO-LLM and the report says so. Section 4 lists
the places this audit deliberately refused a deterministic rewrite.

Two facts frame everything:

1. There is no LLM in the product today. No provider, key, or call site.
   Every SIMPLIFY-TO-LLM verdict therefore adds a dependency, a key, a cost
   line, and an abuse surface. It must pay for itself.
2. The MCP caller already is an LLM. Server-side generation for MCP tools
   duplicates the caller, adds prompt-injection surface from solicitation
   and contractor text, and breaks reproducibility under the anonymous cap.
   Personalization belongs to the caller. This kills most naive LLM
   candidates in the connector slice, correctly.

Deterministic-required, not up for LLM conversion: security, payments,
auth, rate limits, eligibility verdict logic, legal disclaimers and
acknowledgment text. Findings in those areas are about holes or duplication
inside deterministic code, never about replacing it with a model.

## Verdict counts

27 findings: 4 SIMPLIFY-TO-LLM (2 conditional or assistive-only),
15 MAKE-DETERMINISTIC, 5 DELETE, 3 KEEP clusters covering the correctly
deterministic core. The asymmetry is real, not bias: this codebase has no
runtime LLM to over-trust, and its loose parts are manual fulfillment,
fail-open fallbacks, and string matching, not model output. The
over-engineering that exists is mostly duplication (same logic written two
or three times), which is a DELETE problem, not an LLM problem.

## 1. Direction A: deterministic code an LLM would do better or more minimally

Ranked. Only four survive the "adds a provider and a key" test, and two of
those are write-time or assistive, not runtime decision paths.

### A1. Opportunity profile to search pack ignores the profile
- Where: src/lib/matching.ts:47-75. Page claim:
  src/app/dashboard/opportunities/page.tsx:48-53.
- What: 88 lines. Certifications, state, and capacityNotes are collected and
  stored but never used in matching. NAICS codes are passed as keyword
  search, not NAICS filter. SBA link points at the sba.gov homepage while
  src/content/opportunity-directory.ts:55 already has the correct URL.
- Minimal LLM version: at profile-save time only, one call expands
  capacityNotes plus keywords into synonym keyword sets and candidate NAICS
  codes. Deterministic validation after: 6-digit NAICS, at most 8 keywords,
  user confirms, cached on profile. URL construction stays deterministic.
  Deterministic fixes regardless: real NAICS filter params, correct SBA
  URL, per-link button label, dedupe in splitList.
- Tradeoff: one call per profile save, about 1 to 3 seconds, fractions of a
  cent, cacheable, failure falls back to today's pack. Never per render.
- Risk if wrong: suggested NAICS or keywords are useless search links.
  Low, because validation plus user confirmation gate them. Current risk is
  worse: the page promises certification and state matching that does not
  exist.
- Verdict: SIMPLIFY-TO-LLM (hybrid, write-time).

### A2. Blank templates deliver the least value in content
- Where: src/content/templates.ts:14-525, 7 markdown templates.
- What: static blanks with underscore fields. Capability statement and
  past-performance record are exactly "draft from my profile" tasks.
- Minimal LLM version: keep deterministic skeletons and tier gating
  (templates.ts:517-525). Optional LLM draft-fill from opportunity profile
  plus user inputs, labeled draft, source fields only, never auto-certifying
  eligibility or past performance.
- Tradeoff: one user-initiated call per generation, cacheable per profile,
  failure equals today's blank template.
- Risk if wrong: fabricated past performance if trusted. Mitigate with draft
  labeling and source-field-only generation.
- Verdict: SIMPLIFY-TO-LLM (fill layer only, skeletons stay).

### A3. Packet intake triage is manual reading of free text
- Where: src/app/api/packet-intake/route.ts:63-67,
  src/app/packet/page.tsx:201-230.
- What: solicitation, set-aside, and notes are free text. The page warns
  against pasting credentials (page.tsx:228); nothing enforces it. A human
  reads every intake to extract solicitation number, due date, set-aside.
- Minimal LLM version: assistive extraction shown to the concierge as a
  suggestion, raw input preserved, deterministic regex validation still
  gates storage. Flag credential-like content in notes. Never auto-populate
  eligibility-relevant packet fields.
- Tradeoff: one small call per intake, off the user path, failure equals
  today's manual read.
- Risk if wrong: scope creep into auto-filling. Refuse that explicitly.
- Verdict: SIMPLIFY-TO-LLM (assistive only).

### A4. Semantic opportunity ranking, conditional and not yet
- Where: src/lib/connector/opportunities.ts:75-111 ranks by deadline only;
  keyword AND-matching has no relevance notion, no synonyms
  ("custodial" does not match "janitorial").
- Minimal LLM version: rerank the deterministic top 50, IDs in, ordered IDs
  out, validate subset, fall back to deadline order.
- Why not now: the only consumer is an MCP client LLM that already reranks
  for free. Server-side adds provider, key, abuse surface, per-call cost
  against the anon cap, 0.5 to 3 seconds latency, injection via listing
  descriptions. Trigger to revisit: a human-facing web search with no agent
  caller.
- Risk if wrong (building now): paying to duplicate the caller with worse
  reproducibility.
- Verdict: SIMPLIFY-TO-LLM conditional; KEEP deterministic until trigger.

### A5. Things that look like LLM candidates and are not
- 91-lesson curriculum, src/content/*.ts, 4,372 lines. Paid, tier-gated,
  procedurally specific, full of no-guarantee legal framing. Runtime
  generation would need caching to be affordable, at which point it is
  static content with extra failure modes, plus hallucinated government
  procedure and two buyers seeing different lessons. LLM belongs at
  authoring time, which is already the workflow. Verdict: KEEP.
- Guidance prose, src/lib/connector/guidance.ts:17-262. FTC-sensitive:
  free registration, never share credentials, dated rules. A model can
  soften the credential warning or invent links and dates. The MCP caller
  already tailors it. Fix staleness instead: single source shared with
  src/content/free.ts, reviewed_as_of per topic. Verdict: KEEP.
- Readiness score and next action, src/lib/readiness.ts:98-288. Shown on
  every dashboard load, must be reproducible, carries a not-a-prediction
  disclaimer. LLM scoring is per-render cost for guarantee-claim risk.
  Verdict: KEEP. (Weights are unvalidated judgment and next-action ignores
  some factor gaps; that is a product question, not a determinism one.)
- Email templates and disclosure, src/lib/email.ts:17,33-152. Legal text
  must be verbatim and identical every send. Verdict: KEEP.
- Eligibility reason and evidenceNeeded strings, src/lib/eligibility.ts,
  about 200 lines of templated prose. Deterministic strings are the safety
  property: unknown never passes, no eligibility declaration. Verdict: KEEP.
- Opportunity directory URLs, src/content/opportunity-directory.ts:24-388.
  A model would hallucinate plausible portal URLs, the exact failure the
  verification policy exists to prevent. Add a scheduled deterministic link
  checker instead. Verdict: KEEP plus link-checking.
- SLA business-day engine, src/lib/sla.ts, 195 lines. Drives a
  customer-facing promise date. LLM date arithmetic is worse on every axis.
  Verdict: KEEP (one edge bug, B9).
- Marketing copy in tiers.ts. Authoring-time text; a model can draft it, a
  human commits it. Runtime generation next to prices is pure downside.
  priceLabel is derivable from priceCents plus mode; delete the stored
  field to prevent label and price drift. Verdict: KEEP, DELETE priceLabel.

## 2. Direction B: loose implementations that should be deterministic

Ranked by money, legal, and correctness exposure. Each passed the bias
test: a named requirement (money, legal, security, correctness at scale),
not tidiness.

### B1. Packet payment and packet intake are unlinkable
- Where: src/app/packet/page.tsx:97-122 (checkout sends only product,
  acknowledged, ackVersion), src/app/api/checkout/route.ts:99 (metadata:
  userId, product, ack), src/db/schema.ts:236-257 (packet_requests has no
  session or payment column, userId nullable), webhook route.ts:74-101
  (product branch records nothing but an email).
- What: buyer can pay without intake, intake without paying, or use
  different emails. Matching a $499 payment to a solicitation is human
  guesswork by email and timing. The checkout=success banner is cosmetic
  and spoofable.
- Minimal deterministic version: create the packet order row first, pass
  its referenceId in Checkout metadata, webhook marks that row paid. One
  state machine: requested, paid, in_progress, delivered.
- Tradeoff: small schema change. Removes the highest-value manual
  reconciliation in the product.
- Risk if wrong: paid customers unmatched to work; refunds and disputes
  with no authoritative record.
- Verdict: MAKE-DETERMINISTIC. Requirement: money.

### B2. Reconciliation flags every legitimate product sale, repairs nothing
- Where: src/lib/reconcile.ts:70-104, webhook route.ts:74-101.
- What: reconcile diffs paid Checkout sessions against purchases, but
  product sessions deliberately never create a purchases row. Once checkout
  is live, every $499 packet and $79 monitoring payment becomes a permanent
  open case. The sweep only reports; resolution is manual. Subscription
  renewal invoices are invisible to it.
- Minimal deterministic version: diff against the B1 order row; auto-repair
  by replaying the idempotent fulfillment function (unique on session id);
  escalate only unrepairable cases; batch the case insert (N+1 at
  reconcile.ts:110-129).
- Risk if wrong: alert fatigue guarantees a real paid-no-access case is
  ignored among false ones.
- Verdict: MAKE-DETERMINISTIC. Requirement: money.

### B3. Checker can return NO_FAIL with every check "Not applicable"
- Where: src/app/checker/page.tsx:17-65,80-104 vs
  src/lib/eligibility.ts:128-383.
- What: the web checker has a different 8-check set and inline verdict
  logic; "na" is offered for all checks including SAM-active, UEI, and
  exclusions, and counts as pass. All-NA yields NO FAIL ON CHECKED ITEMS.
  Disclaimers are restated in three places (checker page.tsx:131-137,
  eligibility.ts:89-99, mcp route.ts:48-52) and can drift.
- Minimal deterministic version: one shared verdict aggregator and
  disclaimer constants; restrict "na" to set-aside and bonding, treat "na"
  elsewhere as unknown. Differing questions are fine; differing verdict
  semantics are not.
- Tradeoff: zero cost either way. LLM verdict is prohibited territory.
- Risk if wrong: user told nothing fails on a bid they never evidenced;
  web and MCP contradict each other on identical facts.
- Verdict: MAKE-DETERMINISTIC (consolidate, delete duplicate aggregator).
  Requirement: legal.

### B4. Email HTML injection via unescaped interpolation
- Where: src/lib/email.ts:19-24 (wrap), :38 name, :61-66 tier and amount,
  :89,102,113 bid-kit title, :144-147 product and amount. No escaping
  anywhere in the file.
- What: bid-kit title is user-supplied, length-validated only, interpolated
  raw into HTML email from the product sending domain. bidKitStatusEmail
  falls back to a raw status string. APP_URL unset silently produces broken
  relative links at five sites.
- Minimal deterministic version: one escapeHtml applied to every
  interpolated value, status label from a closed map, fail or log if
  APP_URL is unset.
- Tradeoff: about 10 lines, zero cost or latency.
- Risk if wrong: phishing-grade content under BidReceipt domain and
  disclosure; broken links in purchase mail.
- Verdict: MAKE-DETERMINISTIC. Requirement: security, money.

### B5. Stripe lifecycle gaps: subscriptions, partial refunds, disputes
- Where: webhook route.ts:71-72 (comment admits lifecycle unhandled),
  :183-207.
- What: no subscription deleted or updated, invoice payment_failed, or
  dispute handling; a cancelled or charged-back monitoring subscription
  changes nothing. Any charge.refunded, including partial, revokes full
  access. A refund event with no payment_intent is marked processed and
  never retried or cased.
- Minimal deterministic version: handle the four lifecycle events; revoke
  only when amount_refunded is at least amount_total; route pi-less refunds
  to reconcile_cases.
- Risk if wrong: paying customers lose access on partial refunds;
  non-paying subscribers keep monitoring forever.
- Verdict: MAKE-DETERMINISTIC. Requirement: money.

### B6. Packet intake fails open and logs PII
- Where: src/app/api/packet-intake/route.ts:87-133.
- What: DB failure or missing DATABASE_URL writes company, UEI, email, and
  solicitation to console.log and still returns ok:true with a reference id
  that exists nowhere queryable. Reference id is 8 hex chars (32 bits);
  collisions become likely in the tens of thousands and land in the same
  silent log path.
- Minimal deterministic version: fail closed with 503 and retry message;
  lengthen reference id; never log contact email or UEI.
- Tradeoff: a DB outage becomes visible downtime instead of silent lead
  loss. Correct trade for a $499 service.
- Verdict: MAKE-DETERMINISTIC. Requirement: money, privacy.

### B7. Live search filters after the upstream limit; substring matching lies
- Where: src/lib/connector/samgov.ts:109-129 fetches limit (default 10,
  max 50) then post-filters set_aside by substring;
  src/lib/connector/opportunities.ts:129-140 applies agency, due-within,
  and staleness on the truncated list. Keyword semantics diverge by source:
  live searches title only (samgov.ts:115), seed searches five fields
  (opportunities.ts:81-84). matchesState (opportunities.ts:49-95) tests
  word-boundary IN, OR, ME case-insensitively against title and agency, so
  Indiana, Oregon, and Maine match ordinary English. "SDVOSB" does not
  match "Service-Disabled Veteran-Owned"; keyword "it" matches inside
  "security".
- Minimal deterministic version: push set-aside to the API coded parameter
  or over-fetch and paginate to a bounded cap; canonical set-aside enum map
  (pattern exists at eligibility.ts:111-126); parse state only from the
  structured place-of-performance field; word-boundary token match plus a
  small synonym table; one documented keyword semantics.
- Tradeoff: a few extra free SAM.gov calls. An LLM cannot recover records
  never fetched, and embeddings add cost and opaque ranking for a problem a
  table solves.
- Risk if wrong: matching solicitations silently absent; missed bids are
  the core money outcome, and "none exist" is indistinguishable from
  "filtered out after truncation".
- Verdict: MAKE-DETERMINISTIC. Requirement: correctness.

### B8. Bid-kit allowance is check-then-insert with no atomicity
- Where: src/lib/bidkits.ts:42-124, consumed at
  src/app/api/bid-kits/route.ts:62-83.
- What: two concurrent POSTs both read remaining above zero, both insert.
  Entitlement is enforced only by a recomputed read, never reserved.
  Fail-closed on DB error conflates "DB down" with "no kits" and surfaces
  as upgrade prompts. Analytics fires before the insert (route.ts:76), so
  failures count as requests. GET returns unbounded rows.
- Minimal deterministic version: transaction or advisory lock per user
  around check plus insert, or an atomically decremented counter. Log
  after insert; cap GET with limit. Keep the allocation math.
- Risk if wrong: free kits beyond paid allowance; each kit is concierge
  labor, so this is money.
- Verdict: MAKE-DETERMINISTIC. Requirement: money.

### B9. Eligibility judgment calls encoded as hard FAIL; alias and date gaps
- Where: src/lib/eligibility.ts:179-200 (NAICS mismatch is fail while its
  own reason admits a mismatch does not always bar a bid), :286-312 (no
  past performance is fail though teaming may count), :314-343
  (capacityConfirmed false is fail). Alias table :111-126,227-261:
  certification "SBA 8(a)" normalizes to sba8a, not 8a, so hard fail;
  "Women-Owned Small Business" set-aside is unknown. Date check
  :102,143,347 is regex-only: 2026-02-31 passes; invalid asOfDate silently
  falls back to today. SLA cross-year observance bug is the same class:
  src/lib/sla.ts:67-106 misses Dec 31 observance when Jan 1 is Saturday
  (next hit Dec 31, 2027).
- Minimal deterministic version: downgrade NAICS, past-performance, and
  capacity to unknown with evidence-needed; they are not stated-input
  disqualifiers like inactive SAM or exclusion. Expand alias table with
  token-containment match. Real calendar-date parse with round-trip check.
  Include adjacent-year observances in sla holidaysFor, add tests.
- Risk if wrong: user abandons biddable opportunities on an overstated
  FAIL; promised-by date one day early around New Year.
- Verdict: MAKE-DETERMINISTIC. Requirement: legal accuracy.

### B10. Refund-policy evidence lives in prunable, fail-swallowed analytics
- Where: src/app/api/templates/download/route.ts:8-13,33-36;
  src/lib/analytics.ts:20-31,38-48.
- What: the download log backs "no refund after any template download" but
  is an analytics row whose write failures are swallowed while the route
  returns ok:true, and pruneOldAnalytics deletes rows after 24 months.
- Minimal deterministic version: dedicated template_downloads insert, fail
  the request if it does not persist, exempt from analytics pruning or
  prune on the refund-policy horizon stated in the policy.
- Verdict: MAKE-DETERMINISTIC. Requirement: legal, money.

### B11. Webhook idempotency recorded but never enforced; checkout has no
idempotency key; amounts fabricated on fallback
- Where: webhook route.ts:48-54,79,148-170 (event row inserted, never
  checked for already-processed; product branch marks processed before
  sending email); checkout route.ts:81,117 (no idempotencyKey); webhook
  :85,140,155 (amount_total ?? listPrice); no payment_status, currency, or
  amount-equals-expected check anywhere.
- What: Stripe redelivery re-runs fulfillment and duplicates confirmation
  email and analytics. Double-click creates multiple payable sessions. If
  amount_total is ever null, the DB records list price as if paid.
- Minimal deterministic version: claim-transition update on stripe_events;
  idempotency key from user, product, and attempt; reject or case sessions
  where amount or currency differ from expected.
- Verdict: MAKE-DETERMINISTIC. Requirement: money.

### B12. Hand-rolled validation coerces instead of rejecting; schema has no
constraints
- Where: opportunity-profile route.ts:18-35,74-108; readiness
  route.ts:11-19; progress route.ts:43; packet-intake:31-37,61-77;
  free-checklist:8,31-35. Email regex written three times. Unknown
  samStatus silently becomes not_started; any progress action that is not
  "complete" silently reopens the lesson; over-long fields silently
  truncated and stored as if intended; setAsideType accepts any 80-char
  string despite a fixed option list; state regex accepts XX.
  src/db/schema.ts has no check or pgEnum on any status, tier, or role
  column; stripePaymentIntentId is neither unique nor indexed though the
  webhook updates by it; NAICS, keywords, certifications are CSV text;
  analytics meta is JSON in text, truncated mid-string at analytics.ts.
- Minimal deterministic version: one shared schema per route, reject not
  truncate, enums for set-aside, state, status; client and server share
  the packet schema. Check constraints, index on stripePaymentIntentId,
  text array or jsonb for lists and meta.
- Tradeoff: a validator dependency or about 100 shared lines, deleting
  more across routes. Constraints are the cheapest determinism there is.
- Verdict: MAKE-DETERMINISTIC. Requirement: correctness of stored data.
  Note the bias check: this is not "add zod because tidy". Silent coercion
  means stored data diverges from submitted data with no signal.

### B13. Admin auth edges
- Where: src/app/api/admin/reconcile/route.ts:18 (cron secret compared
  with !==, timing-leaky, though fails closed when unset);
  src/lib/admin.ts:49-57 (allowlist trusts emailAddresses[0] with no
  primary or verified check).
- Minimal deterministic version: timingSafeEqual with length guard; match
  only primary verified email; drop the allowlist once a DB admin role is
  seeded and confirmed.
- Verdict: MAKE-DETERMINISTIC. Requirement: security. Severity depends on
  Clerk verification settings; verify before rating.

### B14. SAM.gov detail overpromises; failures silently degrade to seed
- Where: src/lib/connector/samgov.ts:60-84 hardcodes requirements,
  submission_method, amendments, contacts to null and summary to a
  600-char slice (SAM description is often a URL, so summary can be a
  link), while the tool description at mcp route.ts:136-148 still promises
  those fields. opportunities.ts:141-160 falls back to seed on any SAM
  error with only console.error; samFetch (samgov.ts:94-106) has no retry
  and discards the error body. Contractor identity synthesis
  (src/lib/ledger.ts:193-217) takes name from awards[0] and city and state
  from separate find calls, so it can pair a city from one award with a
  state from another.
- Minimal deterministic version: fix the tool description to match
  reality; fetch the description resource or set summary null with explicit
  unavailable fields; bounded retry on 429 and 5xx; surface degraded:true
  on fallback (pattern exists in rate-limit meta). Pick city plus state
  from the same latest award; normalize punctuation and suffix tokens
  before contractor substring match.
- Risk if wrong: calling LLM invents the nulls; users act on seed listings
  believing them live; wrong location attributed to a named business.
- Verdict: MAKE-DETERMINISTIC. Requirement: correctness, legal accuracy.

### B15. Ack and consent versioning relies on a human remembering to bump
- Where: src/lib/ack.ts:6-18, src/lib/consent.ts:6.
- What: the flow is exemplary (server re-checks acknowledged plus exact
  ackVersion, version and timestamp persisted), but if ACK_TEXT changes
  without bumping ACK_VERSION the audit trail silently lies. Consent
  version is not tied to page text. Free-checklist re-signup after
  unsubscribe never reactivates or refreshes consent. Webhook ackAt
  fallback fabricates an ack time for legacy sessions; better null.
- Minimal deterministic version: derive version from a hash of the text so
  wording and version cannot drift.
- Verdict: KEEP design, MAKE-DETERMINISTIC versioning. Requirement: legal.

## 3. DELETE: over-engineering that needs neither LLM nor more determinism

### D1. Ledger implemented twice; web and MCP disagree
- src/app/ledger/shared.tsx:1-91 re-implements src/lib/ledger.ts:106-301
  with different search, sort, and counts. Web displays parsed.count from
  the JSON header rather than awards.length, so a stale header makes the
  legal limitation statement false. Hardcoded "2027" expiry buckets in all
  three ledger pages go stale permanently after 2027. No shape validation
  on parsed JSON. 517 lines web plus 301 lib for one 2,000-row dataset.
- Fix: web pages consume src/lib/ledger.ts; derive expiry year from asOf;
  delete the shared.tsx loader. Aggregation over 2,000 rows is sub-ms; no
  LLM or DB needed until the sample grows about 100x.
- Verdict: DELETE the duplicate.

### D2. Three rate limiters
- MCP limiter (src/lib/ratelimit.ts) is well built: Neon-backed, hashed
  identity, per-caller plus global caps, explicit degraded mode. But form
  routes use a per-instance memory bucket (ratelimit.ts:213-262) that
  resets on restart and multiplies by instance count, and packet-intake
  rolls a third limiter (route.ts:19-29) keying on the leftmost
  x-forwarded-for entry, the client-forgeable end, while ratelimit.ts
  correctly uses rightmost or x-real-ip.
- Fix: one DB-backed limiter with a key, max, window form; delete the
  legacy bucket, the packet-local limiter, and the overloaded
  checkRateLimit signature. About 70 lines and one spoofable identity path
  gone. Keep MCP fail-open-to-memory: documented, bounded, reported.
  Edge simplifications: drop legacy env alias and clientIp wrapper; move
  rate_limit_buckets into schema and migration, delete runtime CREATE
  TABLE. Verify x-real-ip is platform-set; if the app is ever directly
  reachable, per-caller identity is forgeable and only the global cap
  protects quota.
- Verdict: DELETE duplicates, KEEP core.

### D3. Dual catalog: legacy tiers plus BidReceipt products
- src/lib/tiers.ts:1-101 legacy tiers vs :109-149 products; checkout
  :79-138 two session branches; webhook :74-179 two fulfillment branches;
  access and dashboard read legacy only; pricing UI sells only products.
  About 200 lines across tiers, checkout, webhook, and part of the B2
  reconcile design.
- Fix: check the DB for unexpired legacy purchases. If none, delete legacy
  tiers, both branches, and tier gating. If some, freeze legacy read-only
  until expiry and delete on a date. This is a data question; no LLM.
- Verdict: DELETE, conditional on the buyer check.

### D4. MCP schema and hand validators duplicate each other three times
- src/app/mcp/route.ts:109-240 JSON Schema vs :246-375 hand validators vs
  :382-559 per-tool key lists and enum literals repeated a third time.
  Drift means schema advertises what the validator rejects. Body cap
  :679-688 checks only Content-Length; chunked requests reach req.json()
  unbounded, a memory-exhaustion path on a public unauthenticated endpoint.
- Fix: derive allowed keys, enums, and limits from the TOOLS schema, about
  100 lines deleted, or adopt the MCP SDK. Read body as text with a byte
  cap before parsing. Validation stays deterministic.
- Verdict: DELETE duplication, MAKE-DETERMINISTIC body cap.

### D5. Outlines duplicate the curriculum; dead code cluster
- src/content/outlines.ts:8-295 restates lesson titles the lesson files
  already contain; all four outlines are status complete, so the scaffold
  machinery in types.ts:51-55 is dead. Derive lesson lists from LESSONS by
  tier; keep only module objective copy. About 150 lines and one drift
  class deleted. Paywall teaser copy must be stable and reviewed, so LLM
  generation per render would be worse.
- Also: defensive dynamic imports in learn page.tsx:19-29 convert
  build-time errors into silent 404s; write-on-render progress costs 3 DB
  round-trips per view. ledger.ts awardsByAgency has no caller.
  opportunities.ts seedToDetail is a 22-line identity copy. mcp
  toolResult sends payload twice (JSON text plus structuredContent),
  doubling caller token cost; keep only if client compatibility requires
  both, and say so. welcomeEmail name param is never passed.
  getUserTier (access.ts:48-57) fail-closed to free is right, but invalid
  tier strings and DB outages are silently conflated with free users; log
  the error, validate tier explicitly. Analytics (analytics.ts, 60 lines)
  is proportionate only if the admin dashboard is actually read; if not,
  delete module, table, and call sites. That needs a usage answer, not
  more code.
- Verdict: DELETE.

## 4. Where this audit refused a deterministic rewrite (bias check)

- Readiness weights (30/25/20/15/10) are unvalidated judgment. No
  deterministic fix exists; validating them is a product experiment.
  Left alone.
- Self-reported SAM status trusted in readiness and eligibility. Verifying
  it needs SAM data access, not more code. Left as stated-input design,
  which the disclaimers already name.
- Matching synonym expansion: a deterministic synonym table was considered
  and rejected in favor of A1 write-time LLM expansion with validation,
  because the vocabulary is open-ended. The table is only recommended for
  set-aside and state, which are closed vocabularies.
- Template fill, intake triage, semantic ranking: LLM, with deterministic
  gates, per A2, A3, A4. Not converted to rule engines.
- Analytics typing: not recommended unconditionally. If unread, delete;
  typing free-text events for tidiness alone did not pass the bias test.
- Bespoke content block DSL vs Markdown (types.ts:4-11,
  LearnRenderer.tsx:17-77): authoring friction is real, but the DSL buys
  XSS-safety by construction and checklist semantics. Switching trades
  about 130 lines for a dependency and an injection surface. KEEP until
  content needs tables or links badly enough.
- MCP rate limiter fail-open to memory on DB error: kept. It is documented,
  bounded by the global cap, and reported as degraded. Fail-closed would
  be more deterministic and worse product behavior for a free tool.
- Honeypots, server-side prices, test-key gate at checkout:48, lazy Stripe
  client, Clerk middleware: right-sized. No change.

## 5. Correctly deterministic core, do not touch

Eligibility verdict engine (eligibility.ts:345-383), ledger aggregation
and indexes (ledger.ts:135-301), guidance verbatim, MCP validation and
rate limiting and disclaimers, bidkits input validation
(bidkits.ts:134-176), SLA design, SAM URL construction (matching.ts:25-36),
tier gating, ack flow design, stripe.ts (13 lines), middleware.ts (14).
All free, instant, reproducible, legally worded. The only simplifications
available are deletions in section 3.

## 6. Suggested sequence

1. B1 plus B2 together: order row linked to payment, reconcile against it,
   auto-repair. Removes most manual money-matching before checkout is live.
2. B4 email escaping, B6 intake fail-closed, D2 limiter consolidation.
   Small, security and privacy, before any public traffic.
3. B3 checker verdict consolidation, B9 FAIL downgrades. Legal accuracy of
   the free checker, which is the top of funnel.
4. B5, B11, B8, B10: Stripe lifecycle, idempotency, allowance atomicity,
   download evidence. Before live keys.
5. D3 buyer-count check; if zero legacy buyers, delete about 200 lines and
   simplify B2 further.
6. A1 and A2 as the first LLM features, write-time and user-initiated,
   behind deterministic validation. A3 when packet volume makes manual
   triage hurt. A4 only when a human-facing search surface exists.
