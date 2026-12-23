/**
 * BidReceipt DATA/MCP unit tests (determinism audit B7, B14, D1, D4).
 *
 * Run via scripts/run-data-mcp-tests.sh, which compiles the connector,
 * ledger, eligibility, ratelimit, and MCP route modules with tsc into a
 * temp directory and passes that directory as argv[2]. Plain node assert,
 * no test framework, no network: SAM.gov is stubbed through fetch.
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import Module from "node:module";

const base = process.argv[2];
if (!base) {
  console.error("usage: node scripts/test-data-mcp.mjs <compiled-output-dir>");
  process.exit(2);
}

// Deterministic environment: seed mode and in-memory rate limiting unless
// a test opts into a stubbed live SAM.gov.
delete process.env.DATABASE_URL;
delete process.env.SAMGOV_API_KEY;

// Stub next/server and resolve the @/ path alias against compiled output,
// so the real MCP route handler can run under plain node.
class NextResponseStub extends Response {
  static json(body, init = {}) {
    return new NextResponseStub(JSON.stringify(body), {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
  }
}
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "next/server") return { NextResponse: NextResponseStub };
  if (request.startsWith("@/")) {
    return originalLoad.call(this, path.join(base, "src", request.slice(2) + ".js"), parent, isMain);
  }
  return originalLoad.call(this, request, parent, isMain);
};

const require = createRequire(import.meta.url);
function load(rel) {
  const candidate = path.join(base, "src", rel + ".js");
  if (!existsSync(candidate)) throw new Error("compiled module not found: " + candidate);
  return require(candidate);
}

const types = load("lib/connector/types");
const samgov = load("lib/connector/samgov");
const opportunities = load("lib/connector/opportunities");
const ledger = load("lib/ledger");
const mcp = load("app/mcp/route");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log("ok - " + name);
}

function detail(overrides = {}) {
  return {
    notice_id: "TEST1",
    title: "Custodial services for federal building",
    agency: "Department of Veterans Affairs",
    office: null,
    notice_type: "Solicitation",
    posted_date: "2026-12-20",
    response_deadline: "2027-01-15",
    naics: "561720",
    set_aside: "Total Small Business",
    set_aside_code: "small_business",
    place_of_performance: "Denton, TX",
    place_of_performance_state: "TX",
    contract_type: null,
    detail_url: "https://sam.gov/opp/TEST1/view",
    summary: null,
    description: null,
    requirements: null,
    submission_method: null,
    contacts: null,
    amendments: null,
    category: null,
    source: "seed",
    last_verified_at: null,
    unavailable_fields: ["contacts"],
    ...overrides,
  };
}

// --- Canonical set-aside map (B7) ------------------------------------------

await test("canonical set-aside resolves acronyms and long descriptions to one key", () => {
  assert.strictEqual(types.canonicalSetAside("SDVOSB"), "sdvosb");
  assert.strictEqual(
    types.canonicalSetAside("Service-Disabled Veteran-Owned Small Business (SDVOSB)"),
    "sdvosb"
  );
  assert.strictEqual(
    types.canonicalSetAside("Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)"),
    "sdvosb"
  );
  assert.strictEqual(types.canonicalSetAside("SDVOSBC"), "sdvosb");
  assert.strictEqual(types.canonicalSetAside("SDVOSB sole source"), "sdvosb_sole_source");
  assert.strictEqual(types.canonicalSetAside("8(a)"), "8a");
  assert.strictEqual(types.canonicalSetAside("SBA 8(a)"), "8a");
  assert.strictEqual(types.canonicalSetAside("HUBZone"), "hubzone");
  assert.strictEqual(types.canonicalSetAside("SBA-certified Women-Owned Small Business (WOSB)"), "wosb");
  assert.strictEqual(types.canonicalSetAside("Women-Owned Small Business"), "wosb");
  assert.strictEqual(types.canonicalSetAside("Total Small Business"), "small_business");
  assert.strictEqual(types.canonicalSetAside("small_business"), "small_business");
  assert.strictEqual(types.canonicalSetAside("Indian Small Business Economic Enterprise (ISBEE)"), "indian_small_business_economic_enterprise");
  assert.strictEqual(types.canonicalSetAside("None"), "none");
  assert.strictEqual(types.canonicalSetAside("banana"), null);
  assert.strictEqual(types.canonicalSetAside(null), null);
});

// --- Keyword semantics (B7) ------------------------------------------------

await test("keywords are whole-word AND with a synonym table, never substring", () => {
  const opp = detail({ title: "Janitorial services and security screening" });
  assert.strictEqual(opportunities.matchesKeywords(opp, "custodial"), true);
  assert.strictEqual(opportunities.matchesKeywords(opp, "janitorial services"), true);
  assert.strictEqual(opportunities.matchesKeywords(opp, "janitorial plumbing"), false);
  // "it" must not match inside "security".
  assert.strictEqual(opportunities.matchesKeywords(opp, "it"), false);
  const itOpp = detail({ title: "Information technology support" });
  assert.strictEqual(opportunities.matchesKeywords(itOpp, "it"), true);
  const cyber = detail({ title: "Cybersecurity operations center" });
  assert.strictEqual(opportunities.matchesKeywords(cyber, "infosec"), true);
});

// --- State semantics (B7) --------------------------------------------------

await test("state filter reads only the structured place field", () => {
  const trap = detail({
    title: "Indiana Jones exhibit or Maine lobster study",
    agency: "Department of the Interior",
    place_of_performance: "Denton, TX",
    place_of_performance_state: "TX",
  });
  assert.strictEqual(opportunities.matchesFilters(trap, { state: "IN" }, "2026-12-23"), false);
  assert.strictEqual(opportunities.matchesFilters(trap, { state: "OR" }, "2026-12-23"), false);
  assert.strictEqual(opportunities.matchesFilters(trap, { state: "ME" }, "2026-12-23"), false);
  assert.strictEqual(opportunities.matchesFilters(trap, { state: "TX" }, "2026-12-23"), true);
  assert.strictEqual(opportunities.matchesFilters(trap, { state: "XX" }, "2026-12-23"), false);
  assert.strictEqual(opportunities.parsePlaceState("Longmont, CO 80503"), "CO");
  assert.strictEqual(opportunities.parsePlaceState("California"), "CA");
  assert.strictEqual(opportunities.parsePlaceState("NC"), "NC");
  assert.strictEqual(opportunities.parsePlaceState(null), null);
  assert.strictEqual(opportunities.stripPlaceZip("Denton, TX 76209"), "Denton, TX");
});

await test("set-aside filter compares canonical keys, not substrings", () => {
  const opp = detail({
    set_aside: "Service-Disabled Veteran-Owned Small Business (SDVOSB)",
    set_aside_code: "sdvosb",
  });
  assert.strictEqual(opportunities.matchesFilters(opp, { set_aside: "SDVOSB" }, "2026-12-23"), true);
  assert.strictEqual(opportunities.matchesFilters(opp, { set_aside: "VOSB" }, "2026-12-23"), false);
  assert.strictEqual(opportunities.matchesFilters(opp, { set_aside: "veteran" }, "2026-12-23"), false);
});

// --- SAM upstream parameters (B7) ------------------------------------------

await test("SAM search params push set-aside, agency, state, and dates upstream", () => {
  const params = samgov.buildSamSearchParams(
    {
      set_aside: "SDVOSB",
      agency: "Veterans Affairs",
      state: "tx",
      naics: ["561720"],
      posted_within_days: 30,
      due_within_days: 14,
      now: new Date("2026-12-23T12:00:00Z"),
    },
    0
  );
  assert.strictEqual(params.typeOfSetAside, "SDVOSBC");
  assert.strictEqual(params.organizationName, "Veterans Affairs");
  assert.strictEqual(params.state, "TX");
  assert.strictEqual(params.ncode, "561720");
  assert.strictEqual(params.postedFrom, "11/23/2026");
  assert.strictEqual(params.postedTo, "12/23/2026");
  assert.strictEqual(params.rdlfrom, "12/23/2026");
  assert.strictEqual(params.rdlto, "01/06/2027");
  assert.strictEqual(params.title, undefined);
  assert.strictEqual(params.zip, undefined);
});

await test("SAM search params always send the mandatory posted window", () => {
  const params = samgov.buildSamSearchParams({ now: new Date("2026-12-23T12:00:00Z") }, 2);
  assert.strictEqual(params.postedTo, "12/23/2026");
  assert.strictEqual(params.postedFrom, "12/24/2025");
  assert.strictEqual(params.offset, "2");
  // Multiple NAICS codes are not pushed as one invalid ncode value.
  const multi = samgov.buildSamSearchParams({ naics: ["561720", "561612"] }, 0);
  assert.strictEqual(multi.ncode, undefined);
});

// --- SAM detail honesty (B14) ----------------------------------------------

await test("SAM mapping nulls unavailable fields and exposes city and state only", () => {
  const mapped = samgov.mapSamOpportunity({
    noticeId: "abc123",
    title: "Custodial services",
    department: "DEPARTMENT OF VETERANS AFFAIRS",
    subTier: "VETERANS HEALTH ADMINISTRATION",
    office: "VA OFFICE",
    postedDate: "2026-12-20 00:00:00",
    responseDeadLine: "2027-01-15 17:00:00",
    naicsCode: "561720",
    typeOfSetAside: "SDVOSBC",
    typeOfSetAsideDescription: "Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)",
    type: "Solicitation",
    placeOfPerformance: {
      streetAddress: "123 Secret Street",
      city: { name: "Denton" },
      state: { code: "TX" },
      zip: "76209",
    },
    uiLink: "https://sam.gov/opp/abc123/view",
    description: "https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=abc123",
    pointOfContact: [{ fullName: "Jane Doe", email: "jane@example.gov", phone: "555-0100" }],
  });
  assert.strictEqual(mapped.summary, null);
  assert.strictEqual(mapped.description, null);
  assert.strictEqual(mapped.requirements, null);
  assert.strictEqual(mapped.submission_method, null);
  assert.strictEqual(mapped.contacts, null);
  assert.strictEqual(mapped.amendments, null);
  for (const field of ["summary", "description", "requirements", "submission_method", "contacts", "amendments"]) {
    assert.ok(mapped.unavailable_fields.includes(field), field);
  }
  assert.strictEqual(mapped.place_of_performance, "Denton, TX");
  assert.strictEqual(mapped.place_of_performance_state, "TX");
  assert.strictEqual(mapped.set_aside_code, "sdvosb");
  const serialized = JSON.stringify(mapped);
  assert.ok(!serialized.includes("76209"), "ZIP leaked");
  assert.ok(!serialized.includes("Secret Street"), "street leaked");
  assert.ok(!serialized.includes("Jane Doe"), "contact leaked");
  assert.ok(!serialized.includes("noticedesc"), "description URL leaked as text");
});

// --- SAM retry and pagination (B7, B14) ------------------------------------

function fakeResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

await test("SAM fetch retries 429 and 5xx with bounded attempts", async () => {
  let calls = 0;
  const sleeps = [];
  const result = await samgov.samFetchWithRetry("https://example.invalid/search", {
    fetchFn: async () => {
      calls += 1;
      if (calls === 1) return fakeResponse(429, "slow down", { "retry-after": "1" });
      if (calls === 2) return fakeResponse(503, "unavailable");
      return fakeResponse(200, { opportunitiesData: [], totalRecords: 0 });
    },
    sleepFn: async (ms) => sleeps.push(ms),
  });
  assert.strictEqual(calls, 3);
  assert.deepStrictEqual(sleeps, [1000, 750]);
  assert.strictEqual(result.totalRecords, 0);
});

await test("SAM fetch does not retry other statuses and caps attempts", async () => {
  let calls = 0;
  await assert.rejects(
    samgov.samFetchWithRetry("https://example.invalid/search", {
      fetchFn: async () => {
        calls += 1;
        return fakeResponse(400, "bad request");
      },
      sleepFn: async () => {},
    }),
    /SAM\.gov API error: 400/
  );
  assert.strictEqual(calls, 1);

  calls = 0;
  await assert.rejects(
    samgov.samFetchWithRetry("https://example.invalid/search", {
      fetchFn: async () => {
        calls += 1;
        return fakeResponse(500, "boom");
      },
      sleepFn: async () => {},
    }),
    /SAM\.gov API error: 500/
  );
  assert.strictEqual(calls, samgov.SAM_MAX_ATTEMPTS);
});

await test("SAM search paginates to a bounded scan and reports truncation", async () => {
  process.env.SAMGOV_API_KEY = "test-key";
  try {
    const page = (offset) => ({
      totalRecords: 5000,
      opportunitiesData: Array.from({ length: samgov.SAM_PAGE_SIZE }, (_, i) => ({
        noticeId: `n-${offset}-${i}`,
        title: "Plumbing services",
        responseDeadLine: "2027-02-01",
      })),
    });
    let calls = 0;
    const result = await samgov.samgovSearch(
      { keywords: undefined, limit: 10 },
      (o) => o.title.includes("Custodial"),
      {
        fetchFn: async (url) => {
          calls += 1;
          const offset = Number(new URL(url).searchParams.get("offset"));
          return fakeResponse(200, page(offset));
        },
        sleepFn: async () => {},
      }
    );
    assert.strictEqual(calls, samgov.SAM_MAX_PAGES);
    assert.strictEqual(result.scanned, samgov.SAM_MAX_SCAN);
    assert.strictEqual(result.truncated, true);
    assert.strictEqual(result.opportunities.length, 0);
  } finally {
    delete process.env.SAMGOV_API_KEY;
  }
});

// --- Seed fallback degraded flag (B14) -------------------------------------

await test("seed search is not degraded without a key, degraded after live failure", async () => {
  delete process.env.SAMGOV_API_KEY;
  const seedOutcome = await opportunities.searchOpportunities({ include_expired: true, limit: 5 });
  assert.strictEqual(seedOutcome.source, "seed");
  assert.strictEqual(seedOutcome.degraded, false);
  for (const row of seedOutcome.results) {
    assert.ok(!/\d{5}/.test(row.place_of_performance ?? ""), "ZIP in seed place");
  }

  process.env.SAMGOV_API_KEY = "test-key";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => fakeResponse(500, "boom");
  try {
    const degraded = await opportunities.searchOpportunities({ include_expired: true, limit: 5 });
    assert.strictEqual(degraded.source, "seed");
    assert.strictEqual(degraded.degraded, true);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.SAMGOV_API_KEY;
  }
});

await test("seed detail never exposes contacts", async () => {
  delete process.env.SAMGOV_API_KEY;
  const { detail: found } = await opportunities.getOpportunityDetail("1331L526TBRENOVAT");
  assert.ok(found);
  assert.strictEqual(found.contacts, null);
  assert.ok(found.unavailable_fields.includes("contacts"));
  assert.strictEqual(found.place_of_performance, "Longmont, CO");
  assert.strictEqual(found.place_of_performance_state, "CO");
});

await test("seed free text is scrubbed of contacts and ZIP codes", () => {
  const scrubbed = opportunities.scrubSeedText(
    "Email jane.doe@example.gov or call 555-010-2233. Site in Denton, TX 76209."
  );
  assert.ok(!scrubbed.includes("jane.doe@example.gov"));
  assert.ok(!scrubbed.includes("555-010-2233"));
  assert.ok(!scrubbed.includes("76209"));
  assert.ok(scrubbed.includes("Denton, TX"));
  assert.strictEqual(opportunities.scrubSeedText(null), null);
});

// --- Ledger (D1, B14) ------------------------------------------------------

await test("ledger parse validates shape and ignores the header count", () => {
  assert.throws(() => ledger.parseLedgerData(null), /must be a JSON object/);
  assert.throws(() => ledger.parseLedgerData({ awards: "nope" }), /awards must be an array/);
  assert.throws(() => ledger.parseLedgerData({ awards: [42] }), /awards\[0\] must be an object/);
  assert.throws(
    () => ledger.parseLedgerData({ awards: [], naics: { "561720": 7 } }),
    /must be a string label/
  );
  const parsed = ledger.parseLedgerData({
    as_of: "2026-12-22",
    count: 999999,
    awards: [
      { "Recipient Name": "ACME, INC.", "Recipient UEI": "abc123abc123", "Award Amount": 100 },
    ],
  });
  assert.strictEqual(parsed.awards.length, 1);
  assert.strictEqual(ledger.sampleMetadata().awardCount, ledger.ledgerStats().awards);
});

await test("contractor city and state come from the same latest award", () => {
  const awards = [
    { ...ledgerAward(), recipientName: "OLD NAME LLC", city: "Austin", state: "TX", endDate: "2025-01-01", startDate: "2024-01-01", amountUsd: 10 },
    { ...ledgerAward(), recipientName: "NEW NAME INC", city: "Denver", state: null, endDate: "2027-01-01", startDate: "2026-01-01", amountUsd: 5 },
  ];
  const summary = ledger.summarizeContractor("ABC123ABC123", awards);
  assert.strictEqual(summary.name, "NEW NAME INC");
  assert.strictEqual(summary.city, "Denver");
  // State is null from the latest award, never borrowed from the older one.
  assert.strictEqual(summary.state, null);
});

function ledgerAward() {
  return {
    awardId: "A1",
    recipientName: "ACME",
    uei: "ABC123ABC123",
    amountUsd: 1,
    agency: "Agency",
    subAgency: null,
    startDate: null,
    endDate: null,
    naicsCode: "561720",
    naicsDescription: null,
    description: null,
    city: null,
    state: null,
    contractType: null,
  };
}

await test("contractor name search normalizes punctuation and suffixes", () => {
  assert.strictEqual(ledger.normalizeContractorName("Acme, Inc."), "ACME");
  assert.strictEqual(ledger.normalizeContractorName("The Beta Company LLC"), "BETA");
  const stats = ledger.ledgerStats();
  assert.ok(stats.awards > 0);
  const sample = ledger.expiringContracts({ limit: 1 }).contracts[0];
  const firstWord = sample.recipientName.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/)[0];
  const matches = ledger.searchContractors(firstWord.toLowerCase(), 50);
  assert.ok(matches.some((m) => m.uei === sample.uei));
});

await test("expiry year derives from the sample as-of date", () => {
  assert.strictEqual(ledger.expiryYearFromAsOf("2026-12-22"), 2027);
  assert.strictEqual(ledger.expiryYearFromAsOf("2030-01-05"), 2031);
  assert.strictEqual(ledger.expiryYearFromAsOf("unknown date"), null);
  assert.strictEqual(ledger.sampleExpiryYear(), ledger.expiryYearFromAsOf(ledger.sampleMetadata().asOf));
});

// --- MCP route: schema-derived validation and body cap (D4) ----------------

async function mcpCall(name, args) {
  const res = await mcp.POST(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    })
  );
  return { status: res.status, body: await res.json() };
}

await test("MCP keeps six tools and validates from the schema", async () => {
  const listRes = await mcp.POST(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
  );
  const list = await listRes.json();
  assert.strictEqual(list.result.tools.length, 6);

  const unknownKey = await mcpCall("search_opportunities", { bogus: 1 });
  assert.strictEqual(unknownKey.body.error.code, -32602);
  assert.match(unknownKey.body.error.message, /unknown argument "bogus"/);

  const overLimit = await mcpCall("search_opportunities", { limit: 51 });
  assert.strictEqual(overLimit.body.error.code, -32602);
  assert.match(overLimit.body.error.message, /limit must be at most 50/);

  const badEnum = await mcpCall("check_eligibility", { sam_registration_status: "maybe" });
  assert.strictEqual(badEnum.body.error.code, -32602);
  assert.match(badEnum.body.error.message, /must be one of/);

  const missingRequired = await mcpCall("get_opportunity_details", {});
  assert.strictEqual(missingRequired.body.error.code, -32602);
  assert.match(missingRequired.body.error.message, /notice_id is required/);

  const nested = await mcpCall("check_eligibility", {
    size_standard: { type: "revenue", limit: 0, extra: true },
  });
  assert.strictEqual(nested.body.error.code, -32602);

  const badDate = await mcpCall("check_eligibility", { as_of_date: "2026-02-31" });
  assert.strictEqual(badDate.body.error.code, -32602);

  const badState = await mcpCall("search_opportunities", { state: "XX" });
  assert.strictEqual(badState.body.error.code, -32602);
});

await test("MCP search and detail surface seed honesty fields", async () => {
  delete process.env.SAMGOV_API_KEY;
  const search = await mcpCall("search_opportunities", { include_expired: true, limit: 3 });
  const payload = search.body.result.structuredContent;
  assert.strictEqual(payload.data_source, "seed");
  assert.strictEqual(payload.degraded, undefined);
  assert.ok(payload.disclaimer.includes("not a government agency"));
  assert.ok(payload.rate_limit.per_caller_daily_cap > 0);

  const detailCall = await mcpCall("get_opportunity_details", {
    notice_id: "1331L526TBRENOVAT",
  });
  const detailPayload = detailCall.body.result.structuredContent;
  assert.strictEqual(detailPayload.opportunity.contacts, null);
  assert.ok(detailPayload.opportunity.unavailable_fields.includes("contacts"));
  assert.ok(!JSON.stringify(detailPayload).includes("80503"), "ZIP leaked through MCP");
});

await test("MCP body cap applies before parse, including chunked bodies", async () => {
  const oversized = "x".repeat(70000);
  const withLength = await mcp.POST(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversized,
    })
  );
  assert.strictEqual(withLength.status, 413);

  // Chunked: a stream body with no Content-Length header.
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(oversized.slice(0, 40000)));
      controller.enqueue(new TextEncoder().encode(oversized.slice(40000)));
      controller.close();
    },
  });
  const chunked = await mcp.POST(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      duplex: "half",
    })
  );
  assert.strictEqual(chunked.status, 413);

  const malformed = await mcp.POST(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    })
  );
  assert.strictEqual(malformed.status, 400);
});

console.log("\n" + passed + " tests passed");
