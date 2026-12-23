/**
 * BidReceipt unit tests for eligibility + ledger.
 *
 * Run via scripts/run-tests.sh, which compiles src/lib/eligibility.ts and
 * src/lib/ledger.ts with tsc into a temp directory and passes that
 * directory as argv[2]. Plain node assert, no test framework.
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";

const base = process.argv[2];
if (!base) {
  console.error("usage: node scripts/test-bidreceipt.mjs <compiled-output-dir>");
  process.exit(2);
}

const require = createRequire(import.meta.url);
function load(name) {
  const candidates = [
    path.join(base, "src", "lib", name + ".js"),
    path.join(base, "lib", name + ".js"),
    path.join(base, name + ".js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return require(candidate);
  }
  throw new Error("compiled module not found: " + name + " under " + base);
}

const eligibility = load("eligibility");
const { checkEligibility } = eligibility;
const ledger = load("ledger");
const email = load("email");
const ratelimit = load("ratelimit");

let passed = 0;
const pending = [];
function test(name, fn) {
  const result = fn();
  if (result && typeof result.then === "function") {
    pending.push(
      result.then(() => {
        passed += 1;
        console.log("ok - " + name);
      })
    );
  } else {
    passed += 1;
    console.log("ok - " + name);
  }
}

// --- Eligibility verdict logic -------------------------------------------

test("all unknown inputs give INSUFFICIENT_EVIDENCE with 8 unknown checks", () => {
  const r = checkEligibility({});
  assert.strictEqual(r.verdict, "INSUFFICIENT_EVIDENCE");
  assert.strictEqual(r.checks.length, 8);
  assert.ok(r.checks.every((c) => c.status === "unknown"));
  assert.deepStrictEqual(r.counts, { pass: 0, fail: 0, unknown: 8 });
});

const allPassInput = {
  samRegistrationStatus: "active",
  samRegistrationExpiresOn: "2027-12-31",
  uei: "DP49VT4FA4J3",
  opportunityNaics: "541511",
  businessNaicsCodes: ["541511", "541512"],
  sizeStandard: { type: "revenue", limit: 34000000 },
  annualRevenueUsd: 5000000,
  setAsideType: "SDVOSB",
  certifications: ["SDVOSB"],
  exclusionsStatus: "none_found",
  pastPerformance: "relevant",
  requiredBondingUsd: 500000,
  bondingCapacityUsd: 1000000,
  asOfDate: "2026-12-22",
};

test("all pass inputs give NO_FAIL_ON_CHECKED_ITEMS", () => {
  const r = checkEligibility(allPassInput);
  assert.strictEqual(r.verdict, "NO_FAIL_ON_CHECKED_ITEMS");
  assert.ok(r.checks.every((c) => c.status === "pass"));
  assert.deepStrictEqual(r.counts, { pass: 8, fail: 0, unknown: 0 });
});

test("one fail among passes gives FAIL_ON_STATED_INPUTS", () => {
  const r = checkEligibility({ ...allPassInput, samRegistrationStatus: "not_registered" });
  assert.strictEqual(r.verdict, "FAIL_ON_STATED_INPUTS");
  assert.strictEqual(r.counts.fail, 1);
  assert.strictEqual(r.counts.pass, 7);
});

test("fail beats unknown", () => {
  const r = checkEligibility({ exclusionsStatus: "excluded" });
  assert.strictEqual(r.verdict, "FAIL_ON_STATED_INPUTS");
});

test("expired SAM registration fails even when stated active", () => {
  const r = checkEligibility({
    samRegistrationStatus: "active",
    samRegistrationExpiresOn: "2026-01-01",
    asOfDate: "2026-12-22",
  });
  const sam = r.checks.find((c) => c.id === "sam_registration");
  assert.strictEqual(sam.status, "fail");
});

test("set-aside without matching certification fails; unstated stays unknown", () => {
  const stated = checkEligibility({ setAsideType: "HUBZone", certifications: ["WOSB"] });
  assert.strictEqual(
    stated.checks.find((c) => c.id === "set_aside_certification").status,
    "fail"
  );
  const unstated = checkEligibility({ setAsideType: "HUBZone" });
  assert.strictEqual(
    unstated.checks.find((c) => c.id === "set_aside_certification").status,
    "unknown"
  );
  const emptyStated = checkEligibility({ setAsideType: "HUBZone", certifications: [] });
  assert.strictEqual(
    emptyStated.checks.find((c) => c.id === "set_aside_certification").status,
    "fail"
  );
});

test("VOSB alone does not pass an SDVOSB set-aside; SDVOSB passes a VOSB set-aside", () => {
  const vosbOnly = checkEligibility({ setAsideType: "SDVOSB", certifications: ["VOSB"] });
  assert.strictEqual(
    vosbOnly.checks.find((c) => c.id === "set_aside_certification").status,
    "fail"
  );
  const sdvosb = checkEligibility({ setAsideType: "VOSB", certifications: ["SDVOSB"] });
  assert.strictEqual(
    sdvosb.checks.find((c) => c.id === "set_aside_certification").status,
    "pass"
  );
});

test("result never uses the word eligible and carries disclaimer plus free route", () => {
  for (const input of [{}, allPassInput, { exclusionsStatus: "excluded" }]) {
    const r = checkEligibility(input);
    assert.ok(!JSON.stringify(r).toLowerCase().includes("eligible"));
    assert.ok(r.disclaimer.length > 0);
    assert.ok(r.freeHelpNote.includes("APEX"));
    assert.ok(r.freeHelpNote.includes("free"));
  }
});

// --- Ledger ---------------------------------------------------------------

test("ledger indexes are populated", () => {
  const stats = ledger.ledgerStats();
  assert.ok(stats.awards > 0, "awards > 0");
  assert.ok(stats.contractors > 0, "contractors > 0");
  assert.ok(stats.agencies > 0, "agencies > 0");
  assert.ok(stats.naicsCodes > 0, "naicsCodes > 0");
});

test("naicsSummary counts add up to the award count", () => {
  const summary = ledger.naicsSummary();
  const total = summary.reduce((s, row) => s + row.awardCount, 0);
  assert.strictEqual(total, ledger.ledgerStats().awards);
  for (const row of summary) {
    assert.match(row.naicsCode, /^\d{6}$/);
    assert.ok(row.contractorCount > 0);
    assert.ok(row.minAmountUsd <= row.maxAmountUsd);
  }
});

test("sample metadata states the bounded sample, floor, and as-of date", () => {
  const meta = ledger.sampleMetadata();
  assert.ok(meta.awardCount > 0);
  assert.ok(meta.floorAmountUsd > 0);
  assert.ok(meta.ceilingAmountUsd >= meta.floorAmountUsd);
  assert.match(meta.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(meta.limitation.includes("Bounded sample"));
  assert.ok(meta.limitation.includes(meta.asOf));
});

test("expiringContracts filters by year and sorts by end date", () => {
  const { totalMatching, contracts } = ledger.expiringContracts({ year: 2027, limit: 25 });
  assert.ok(totalMatching >= contracts.length);
  assert.ok(contracts.length > 0);
  for (const c of contracts) assert.ok(c.endDate.startsWith("2027-"));
  const dates = contracts.map((c) => c.endDate);
  assert.deepStrictEqual(dates, [...dates].sort());
});

test("expiringContracts filters by NAICS and respects limit", () => {
  const code = ledger.naicsSummary()[0].naicsCode;
  const { contracts } = ledger.expiringContracts({ naics: code, year: 2027, limit: 5 });
  assert.ok(contracts.length <= 5);
  for (const c of contracts) assert.strictEqual(c.naicsCode, code);
});

test("getContractor and searchContractors agree on a real sample record", () => {
  const { contracts } = ledger.expiringContracts({ year: 2027, limit: 1 });
  assert.ok(contracts.length > 0);
  const uei = contracts[0].uei;
  assert.match(uei, /^[A-Z0-9]{12}$/);
  const detail = ledger.getContractor(uei.toLowerCase());
  assert.ok(detail !== null);
  assert.strictEqual(detail.uei, uei);
  assert.ok(detail.awardCount >= 1);
  assert.strictEqual(detail.awards.length, detail.awardCount);
  const nameWord = detail.name.split(/\s+/)[0];
  const matches = ledger.searchContractors(nameWord, 50);
  assert.ok(matches.some((m) => m.uei === uei));
  assert.strictEqual(ledger.getContractor("ZZZZZZZZZZZZ"), null);
});

test("contractor records expose city and state only, no street address fields", () => {
  const { contracts } = ledger.expiringContracts({ year: 2027, limit: 10 });
  for (const c of contracts) {
    assert.ok("city" in c && "state" in c);
    for (const key of Object.keys(c)) {
      assert.ok(!/street|address|zip|duns|contact/i.test(key), "unexpected field " + key);
    }
  }
});


// --- Verdict aggregation (B3: shared aggregator, na rules) ----------------

test("all-na applicable checks give INSUFFICIENT_EVIDENCE, never NO_FAIL", () => {
  const r = eligibility.aggregateVerdict([
    { id: "set-aside-cert", status: "na", naApplicable: true },
    { id: "bonding-license", status: "na", naApplicable: true },
  ]);
  assert.strictEqual(r.verdict, "INSUFFICIENT_EVIDENCE");
  assert.deepStrictEqual(r.counts, { pass: 0, fail: 0, unknown: 0, na: 2 });
});

test("empty entry list gives INSUFFICIENT_EVIDENCE", () => {
  assert.strictEqual(eligibility.aggregateVerdict([]).verdict, "INSUFFICIENT_EVIDENCE");
});

test("na on a check where it cannot apply counts as unknown", () => {
  const r = eligibility.aggregateVerdict([
    { id: "sam-active", status: "na", naApplicable: false },
    { id: "uei-match", status: "pass" },
    { id: "exclusions", status: "na" },
  ]);
  assert.strictEqual(r.verdict, "INSUFFICIENT_EVIDENCE");
  assert.strictEqual(r.counts.unknown, 2);
  assert.strictEqual(r.counts.na, 0);
});

test("passes plus honored na give NO_FAIL_ON_CHECKED_ITEMS", () => {
  const r = eligibility.aggregateVerdict([
    { id: "sam-active", status: "pass" },
    { id: "set-aside-cert", status: "na", naApplicable: true },
    { id: "bonding-license", status: "na", naApplicable: true },
  ]);
  assert.strictEqual(r.verdict, "NO_FAIL_ON_CHECKED_ITEMS");
});

test("fail beats honored na and unknown in the aggregator", () => {
  const r = eligibility.aggregateVerdict([
    { id: "sam-active", status: "fail" },
    { id: "set-aside-cert", status: "na", naApplicable: true },
    { id: "uei-match", status: "unknown" },
  ]);
  assert.strictEqual(r.verdict, "FAIL_ON_STATED_INPUTS");
});

test("disclaimer constants are the single exported source", () => {
  assert.ok(eligibility.BIDRECEIPT_DISCLAIMER.includes("not a government agency"));
  assert.ok(eligibility.BIDRECEIPT_DISCLAIMER.includes("SAM.gov registration is free"));
  assert.ok(eligibility.ELIGIBILITY_DISCLAIMER.includes("not a determination"));
  assert.strictEqual(checkEligibility({}).disclaimer, eligibility.ELIGIBILITY_DISCLAIMER);
  assert.strictEqual(checkEligibility({}).freeHelpNote, eligibility.FREE_HELP_NOTE);
});

// --- B9: judgment calls are unknown, aliases, calendar dates --------------

test("NAICS mismatch is unknown, not fail", () => {
  const r = checkEligibility({ ...allPassInput, businessNaicsCodes: ["541512"] });
  assert.strictEqual(r.checks.find((c) => c.id === "naics_match").status, "unknown");
  assert.strictEqual(r.verdict, "INSUFFICIENT_EVIDENCE");
});

test("no past performance when required is unknown, not fail", () => {
  const r = checkEligibility({
    ...allPassInput,
    pastPerformance: "none",
    pastPerformanceRequired: true,
  });
  assert.strictEqual(r.checks.find((c) => c.id === "past_performance").status, "unknown");
  assert.strictEqual(r.verdict, "INSUFFICIENT_EVIDENCE");
});

test("unconfirmed capacity is unknown, not fail", () => {
  const r = checkEligibility({
    ...allPassInput,
    requiredBondingUsd: undefined,
    bondingCapacityUsd: undefined,
    capacityConfirmed: false,
  });
  assert.strictEqual(r.checks.find((c) => c.id === "bonding_or_capacity").status, "unknown");
  assert.strictEqual(r.verdict, "INSUFFICIENT_EVIDENCE");
});

test("stated-input disqualifiers still fail", () => {
  const size = checkEligibility({ ...allPassInput, annualRevenueUsd: 99000000 });
  assert.strictEqual(size.checks.find((c) => c.id === "size_standard").status, "fail");
  const bond = checkEligibility({ ...allPassInput, bondingCapacityUsd: 100 });
  assert.strictEqual(bond.checks.find((c) => c.id === "bonding_or_capacity").status, "fail");
  const cert = checkEligibility({ setAsideType: "HUBZone", certifications: [] });
  assert.strictEqual(cert.checks.find((c) => c.id === "set_aside_certification").status, "fail");
});

test("SBA 8(a) certification matches an 8(a) set-aside", () => {
  for (const cert of ["SBA 8(a)", "8(a)", "SBA 8(a) certified", "8(a) Business Development"]) {
    const r = checkEligibility({ setAsideType: "8(a)", certifications: [cert] });
    assert.strictEqual(
      r.checks.find((c) => c.id === "set_aside_certification").status,
      "pass",
      cert
    );
  }
  const r = checkEligibility({ setAsideType: "SBA 8(a)", certifications: ["8(a)"] });
  assert.strictEqual(r.checks.find((c) => c.id === "set_aside_certification").status, "pass");
});

test("Women-Owned Small Business set-aside is recognized", () => {
  for (const setAside of ["Women-Owned Small Business", "WOSB", "Women-Owned"]) {
    const r = checkEligibility({ setAsideType: setAside, certifications: ["WOSB"] });
    assert.strictEqual(
      r.checks.find((c) => c.id === "set_aside_certification").status,
      "pass",
      setAside
    );
  }
  const spelled = checkEligibility({
    setAsideType: "WOSB",
    certifications: ["Women-Owned Small Business"],
  });
  assert.strictEqual(
    spelled.checks.find((c) => c.id === "set_aside_certification").status,
    "pass"
  );
});

test("EDWOSB and SDVOSB long forms are not read as WOSB or VOSB", () => {
  const edwosbSetAside = checkEligibility({
    setAsideType: "Economically Disadvantaged Women-Owned Small Business",
    certifications: ["WOSB"],
  });
  assert.strictEqual(
    edwosbSetAside.checks.find((c) => c.id === "set_aside_certification").status,
    "fail"
  );
  const edwosbHeld = checkEligibility({ setAsideType: "WOSB", certifications: ["EDWOSB"] });
  assert.strictEqual(
    edwosbHeld.checks.find((c) => c.id === "set_aside_certification").status,
    "pass"
  );
  const sdvosb = checkEligibility({
    setAsideType: "Service-Disabled Veteran-Owned Small Business",
    certifications: ["SDVOSB"],
  });
  assert.strictEqual(
    sdvosb.checks.find((c) => c.id === "set_aside_certification").status,
    "pass"
  );
  const vosbOnly = checkEligibility({
    setAsideType: "SDVOSB",
    certifications: ["Veteran-Owned Small Business"],
  });
  assert.strictEqual(
    vosbOnly.checks.find((c) => c.id === "set_aside_certification").status,
    "fail"
  );
});

test("calendar date validation rejects dates that do not exist", () => {
  assert.strictEqual(eligibility.isValidIsoCalendarDate("2026-02-31"), false);
  assert.strictEqual(eligibility.isValidIsoCalendarDate("2026-02-29"), false);
  assert.strictEqual(eligibility.isValidIsoCalendarDate("2024-02-29"), true);
  assert.strictEqual(eligibility.isValidIsoCalendarDate("2026-13-01"), false);
  assert.strictEqual(eligibility.isValidIsoCalendarDate("2026-12-22"), true);
  assert.strictEqual(eligibility.isValidIsoCalendarDate("12/22/2026"), false);
});

test("impossible SAM expiration date is unknown, not a pass", () => {
  const r = checkEligibility({
    samRegistrationStatus: "active",
    samRegistrationExpiresOn: "2026-02-31",
    asOfDate: "2026-12-22",
  });
  assert.strictEqual(r.checks.find((c) => c.id === "sam_registration").status, "unknown");
});

test("invalid as-of date does not silently fall back to today", () => {
  const r = checkEligibility({
    samRegistrationStatus: "active",
    samRegistrationExpiresOn: "2027-12-31",
    asOfDate: "2026-02-31",
  });
  assert.strictEqual(r.checks.find((c) => c.id === "sam_registration").status, "unknown");
});

// --- B4: email escaping, closed status map, APP_URL origin ----------------

const XSS = '<script>alert("x")</script><a href="https://evil.example">click</a>';

test("escapeHtml escapes markup and quotes", () => {
  assert.strictEqual(
    email.escapeHtml('<a href="x">\'&\'</a>'),
    "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"
  );
});

test("bid-kit title is escaped in every bid-kit email", () => {
  process.env.APP_URL = "https://example.com";
  for (const template of [
    email.bidKitReceivedEmail(XSS, "2027-01-05"),
    email.bidKitStatusEmail(XSS, "in_progress"),
    email.bidKitDeliveredEmail(XSS),
  ]) {
    assert.ok(!template.html.includes("<script>"), template.subject);
    assert.ok(!template.html.includes('href="https://evil.example"'), template.subject);
    assert.ok(template.html.includes("&lt;script&gt;"), template.subject);
  }
});

test("welcome name, tier, amount, and product values are escaped", () => {
  process.env.APP_URL = "https://example.com";
  const welcome = email.welcomeEmail(XSS);
  assert.ok(!welcome.html.includes("<script>"));
  const purchase = email.purchaseConfirmationEmail({
    tierName: XSS,
    amount: XSS,
    expires: XSS,
    termMonths: 12,
  });
  assert.ok(!purchase.html.includes("<script>"));
  const product = email.productPurchaseEmail({
    productName: XSS,
    amount: XSS,
    subscription: false,
  });
  assert.ok(!product.html.includes("<script>"));
  assert.ok(!product.html.includes('href="https://evil.example"'));
});

test("bid-kit status label comes from a closed map, never the raw status", () => {
  process.env.APP_URL = "https://example.com";
  const unknown = email.bidKitStatusEmail("Kit", XSS);
  assert.ok(!unknown.subject.includes("<script>"));
  assert.ok(!unknown.html.includes("<script>"));
  assert.ok(unknown.subject.includes("has been updated"));
  assert.ok(email.bidKitStatusEmail("Kit", "in_progress").subject.includes("is now being prepared"));
  assert.ok(email.bidKitStatusEmail("Kit", "requested").subject.includes("has been received"));
  assert.ok(email.bidKitStatusEmail("Kit", "delivered").subject.includes("is ready"));
});

test("subjects strip line breaks from interpolated values", () => {
  const product = email.productPurchaseEmail({
    productName: "Packet\r\nBcc: victim@example.com",
    amount: "$499",
    subscription: false,
  });
  assert.ok(!/[\r\n]/.test(product.subject));
});

test("APP_URL links use the origin only, dropping path and query", () => {
  process.env.APP_URL = "https://example.com/some/path?next=https://evil.example";
  const welcome = email.welcomeEmail();
  assert.ok(welcome.html.includes('href="https://example.com/dashboard"'));
  assert.ok(!welcome.html.includes("evil.example"));
  assert.strictEqual(email.emailAppOrigin(), "https://example.com");
});

test("missing or invalid APP_URL omits links instead of relative or script links", () => {
  delete process.env.APP_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
  const missing = email.welcomeEmail();
  assert.ok(!missing.html.includes('href="/dashboard"'));
  assert.ok(missing.html.includes("Go to your dashboard"));
  process.env.APP_URL = "javascript:alert(1)";
  const invalid = email.welcomeEmail();
  assert.ok(!invalid.html.includes("javascript:"));
  assert.strictEqual(email.emailAppOrigin(), null);
  delete process.env.APP_URL;
});

// --- D2: one rate limiter, identity rules, MCP caps ------------------------

function reqWithHeaders(headers) {
  return new Request("https://example.com/", { headers });
}

test("caller identity prefers x-real-ip, then rightmost forwarded entry", () => {
  assert.strictEqual(
    ratelimit.callerIdentity(
      reqWithHeaders({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1, 192.0.2.1" })
    ),
    "203.0.113.9"
  );
  assert.strictEqual(
    ratelimit.callerIdentity(reqWithHeaders({ "x-forwarded-for": "198.51.100.1, 192.0.2.1" })),
    "192.0.2.1"
  );
  assert.strictEqual(ratelimit.callerIdentity(reqWithHeaders({})), "unknown-shared");
});

test("prepending a forged forwarded entry does not change identity", () => {
  const plain = ratelimit.callerIdentity(reqWithHeaders({ "x-forwarded-for": "192.0.2.1" }));
  const forged = ratelimit.callerIdentity(
    reqWithHeaders({ "x-forwarded-for": "203.0.113.66, 198.51.100.7, 192.0.2.1" })
  );
  assert.strictEqual(forged, plain);
  assert.notStrictEqual(forged, "203.0.113.66");
});

test("window limiter allows max calls then blocks, memory backend without DB", async () => {
  const key = "test-window:" + Date.now();
  const first = await ratelimit.checkWindowRateLimit({ key, max: 2, windowMs: 60_000 });
  const second = await ratelimit.checkWindowRateLimit({ key, max: 2, windowMs: 60_000 });
  const third = await ratelimit.checkWindowRateLimit({ key, max: 2, windowMs: 60_000 });
  assert.strictEqual(first.allowed, true);
  assert.strictEqual(first.remaining, 1);
  assert.strictEqual(second.allowed, true);
  assert.strictEqual(second.remaining, 0);
  assert.strictEqual(third.allowed, false);
  assert.strictEqual(third.remaining, 0);
  assert.strictEqual(third.backend, "memory-best-effort");
  assert.strictEqual(third.degraded, false);
});

test("window limiter rejects invalid options", async () => {
  await assert.rejects(() => ratelimit.checkWindowRateLimit({ key: "", max: 1, windowMs: 1000 }));
  await assert.rejects(() => ratelimit.checkWindowRateLimit({ key: "k", max: 0, windowMs: 1000 }));
  await assert.rejects(() => ratelimit.checkWindowRateLimit({ key: "k", max: 1, windowMs: 0 }));
});

test("IP limiter buckets by rightmost identity, not the forgeable leftmost", async () => {
  const scope = "test-ip-" + Date.now();
  const opts = { scope, max: 1, windowMs: 60_000 };
  const first = await ratelimit.checkIpRateLimit(
    reqWithHeaders({ "x-forwarded-for": "198.51.100.1, 192.0.2.55" }),
    opts
  );
  const forgedLeftmost = await ratelimit.checkIpRateLimit(
    reqWithHeaders({ "x-forwarded-for": "203.0.113.66, 192.0.2.55" }),
    opts
  );
  const otherCaller = await ratelimit.checkIpRateLimit(
    reqWithHeaders({ "x-real-ip": "203.0.113.10" }),
    opts
  );
  assert.strictEqual(first.allowed, true);
  assert.strictEqual(forgedLeftmost.allowed, false);
  assert.strictEqual(otherCaller.allowed, true);
});

test("rate limit keys are hashed, never stored raw", () => {
  const hashed = ratelimit.hashRateLimitKey("packet-intake:192.0.2.55");
  assert.match(hashed, /^[0-9a-f]{64}$/);
  assert.ok(!hashed.includes("192.0.2.55"));
});

test("MCP per-caller and global caps both hold on the shared store", async () => {
  process.env.MCP_ANON_DAILY_CAP = "2";
  process.env.MCP_GLOBAL_DAILY_CAP = "3";
  try {
    const callerA = () => reqWithHeaders({ "x-real-ip": "203.0.113.201" });
    const callerB = () => reqWithHeaders({ "x-real-ip": "203.0.113.202" });
    assert.strictEqual((await ratelimit.checkMcpRateLimit(callerA())).allowed, true);
    assert.strictEqual((await ratelimit.checkMcpRateLimit(callerA())).allowed, true);
    const overCaller = await ratelimit.checkMcpRateLimit(callerA());
    assert.strictEqual(overCaller.allowed, false);
    assert.strictEqual(overCaller.scope, "per-caller");
    // The blocked caller did not consume global budget: one slot remains.
    assert.strictEqual((await ratelimit.checkMcpRateLimit(callerB())).allowed, true);
    const overGlobal = await ratelimit.checkMcpRateLimit(callerB());
    assert.strictEqual(overGlobal.allowed, false);
    assert.strictEqual(overGlobal.scope, "global");
    assert.strictEqual(overGlobal.backend, "memory-best-effort");
  } finally {
    delete process.env.MCP_ANON_DAILY_CAP;
    delete process.env.MCP_GLOBAL_DAILY_CAP;
  }
});

test("window limiter limits migrated callers", async () => {
  const key = "test-window:" + Date.now();
  assert.strictEqual((await ratelimit.checkWindowRateLimit({ key, max: 1, windowMs: 60_000 })).allowed, true);
  assert.strictEqual((await ratelimit.checkWindowRateLimit({ key, max: 1, windowMs: 60_000 })).allowed, false);
});

await Promise.all(pending);
console.log("\n" + passed + " tests passed");
