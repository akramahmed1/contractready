/**
 * Stage 2 A1/A2 unit tests: LLM client gating, deterministic validation,
 * fallback behavior, and the matching search pack.
 *
 * Run via scripts/run-tests.sh, which compiles src/lib/llm.ts and
 * src/lib/matching.ts with tsc into a temp directory passed as argv[2].
 * Plain node assert, mocked fetch, no network, no API key.
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";

const base = process.argv[2];
if (!base) {
  console.error("usage: node scripts/test-llm-matching.mjs <compiled-output-dir>");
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

const llm = load("llm");
const matching = load("matching");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log("ok - " + name);
}

const NO_KEY = {};
const WITH_KEY = {
  LLM_API_KEY: "test-key",
  LLM_BASE_URL: "https://provider.example/v1/",
  LLM_MODEL: "test-model",
};

function mockFetch(content, capture) {
  return async (url, init) => {
    if (capture) capture.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content } }] }),
    };
  };
}

// --- Gating: no key, no fetch, no spend ------------------------------------

await test("llmEnabled is false without a key and true with one", () => {
  assert.strictEqual(llm.llmEnabled(NO_KEY), false);
  assert.strictEqual(llm.llmEnabled({ LLM_API_KEY: "  " }), false);
  assert.strictEqual(llm.llmEnabled(WITH_KEY), true);
  const config = llm.llmConfig(WITH_KEY);
  assert.strictEqual(config.baseUrl, "https://provider.example/v1");
  assert.strictEqual(config.model, "test-model");
});

await test("chatComplete without a key returns null and never calls fetch", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error("must not be called");
  };
  const out = await llm.chatComplete([{ role: "user", content: "hi" }], {
    env: NO_KEY,
    fetchImpl,
  });
  assert.strictEqual(out, null);
  assert.strictEqual(calls, 0);
});

await test("expansion and draft fill without a key return null, no fetch", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error("must not be called");
  };
  const expansion = await llm.expandProfileSuggestions(
    { capacityNotes: "janitorial crews", keywords: ["cleaning"], naicsCodes: ["561720"] },
    { env: NO_KEY, fetchImpl }
  );
  const draft = await llm.draftTemplateFill(
    { templateTitle: "T", skeleton: "# T", profile: null, inputs: "" },
    { env: NO_KEY, fetchImpl }
  );
  assert.strictEqual(expansion, null);
  assert.strictEqual(draft, null);
  assert.strictEqual(calls, 0);
});

// --- Chat client behavior with a key ----------------------------------------

await test("chatComplete posts to the configured base URL and model", async () => {
  const capture = [];
  const out = await llm.chatComplete([{ role: "user", content: "hi" }], {
    env: WITH_KEY,
    fetchImpl: mockFetch("hello", capture),
  });
  assert.strictEqual(out, "hello");
  assert.strictEqual(capture[0].url, "https://provider.example/v1/chat/completions");
  const body = JSON.parse(capture[0].init.body);
  assert.strictEqual(body.model, "test-model");
  assert.strictEqual(capture[0].init.headers.Authorization, "Bearer test-key");
});

await test("chatComplete returns null on HTTP error and on malformed body", async () => {
  const httpError = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const malformed = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const opts = { env: WITH_KEY };
  assert.strictEqual(
    await llm.chatComplete([{ role: "user", content: "hi" }], { ...opts, fetchImpl: httpError }),
    null
  );
  assert.strictEqual(
    await llm.chatComplete([{ role: "user", content: "hi" }], { ...opts, fetchImpl: malformed }),
    null
  );
});

await test("chatComplete times out to null", async () => {
  const hanging = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const out = await llm.chatComplete([{ role: "user", content: "hi" }], {
    env: WITH_KEY,
    fetchImpl: hanging,
    timeoutMs: 20,
  });
  assert.strictEqual(out, null);
});

// --- A1 validation -----------------------------------------------------------

await test("validateExpansion enforces NAICS shape, caps, and dedupe", () => {
  const raw = {
    keywords: [
      "Custodial Services",
      "custodial services",
      "cleaning",
      "x",
      "a keyword, with comma",
      "k".repeat(41),
      "floor care",
      "window washing",
      "day porter",
      "restroom servicing",
      "trash removal",
      "pressure washing",
      "one too many",
      42,
    ],
    naicsCodes: ["561720", "561790", "12345", "1234567", "abcdef", "561790", 561210],
  };
  const out = llm.validateExpansion(raw, {
    keywords: ["cleaning"],
    naicsCodes: ["561720"],
  });
  assert.deepStrictEqual(out.keywords, [
    "Custodial Services",
    "floor care",
    "window washing",
    "day porter",
    "restroom servicing",
    "trash removal",
    "pressure washing",
    "one too many",
  ]);
  assert.strictEqual(out.keywords.length, 8);
  assert.deepStrictEqual(out.naicsCodes, ["561790", "561210"]);
});

await test("validateExpansion tolerates junk input", () => {
  const existing = { keywords: [], naicsCodes: [] };
  assert.deepStrictEqual(llm.validateExpansion(null, existing), {
    keywords: [],
    naicsCodes: [],
  });
  assert.deepStrictEqual(llm.validateExpansion("nope", existing), {
    keywords: [],
    naicsCodes: [],
  });
  assert.deepStrictEqual(
    llm.validateExpansion({ keywords: "x", naicsCodes: {} }, existing),
    { keywords: [], naicsCodes: [] }
  );
});

await test("expandProfileSuggestions parses fenced JSON and caches by hash", async () => {
  const capture = [];
  const fetchImpl = mockFetch(
    '```json\n{"keywords":["custodial"],"naicsCodes":["561790","bad"]}\n```',
    capture
  );
  const input = {
    capacityNotes: "Nightly office cleaning crews",
    keywords: ["janitorial"],
    naicsCodes: ["561720"],
  };
  const first = await llm.expandProfileSuggestions(input, { env: WITH_KEY, fetchImpl });
  assert.deepStrictEqual(first, { keywords: ["custodial"], naicsCodes: ["561790"] });
  const second = await llm.expandProfileSuggestions(input, { env: WITH_KEY, fetchImpl });
  assert.deepStrictEqual(second, first);
  assert.strictEqual(capture.length, 1, "second call served from cache");
  assert.strictEqual(
    llm.expansionInputHash(input),
    llm.expansionInputHash({ ...input, keywords: ["JANITORIAL"] })
  );
});

await test("expandProfileSuggestions returns null on unparseable output", async () => {
  const out = await llm.expandProfileSuggestions(
    { capacityNotes: "unique notes for this test", keywords: [], naicsCodes: [] },
    { env: WITH_KEY, fetchImpl: mockFetch("not json at all") }
  );
  assert.strictEqual(out, null);
});

await test("pending suggestions round-trip and clear", () => {
  llm.setPendingSuggestions("user-1", "hash", { keywords: ["a"], naicsCodes: [] });
  assert.deepStrictEqual(llm.getPendingSuggestions("user-1").suggestions.keywords, ["a"]);
  llm.clearPendingSuggestions("user-1");
  assert.strictEqual(llm.getPendingSuggestions("user-1"), null);
  llm.setPendingSuggestions("user-1", "hash", { keywords: [], naicsCodes: [] });
  assert.strictEqual(llm.getPendingSuggestions("user-1"), null);
});

// --- A2 draft fill -----------------------------------------------------------

await test("draftTemplateFill adds the DRAFT banner and strips long dashes", async () => {
  const draft = await llm.draftTemplateFill(
    {
      templateTitle: "Capability Statement Builder",
      skeleton: "# Capability Statement\nCompany: ____",
      profile: {
        companyName: "Acme Services LLC",
        naicsCodes: "561720",
        certifications: null,
        state: "TX",
        keywords: "janitorial",
        capacityNotes: null,
      },
      inputs: "",
    },
    { env: WITH_KEY, fetchImpl: mockFetch("# Capability Statement\nCompany: Acme \u2014 Services") }
  );
  assert.ok(draft.startsWith("DRAFT - generated from your profile"));
  assert.ok(draft.includes("Acme - Services"));
  assert.ok(!/[\u2013\u2014]/.test(draft));
});

await test("cleanDraftText rejects empty and oversized drafts", () => {
  assert.strictEqual(llm.cleanDraftText("   "), null);
  assert.strictEqual(llm.cleanDraftText("x".repeat(20001)), null);
  assert.strictEqual(llm.cleanDraftText(" ok "), "ok");
});

// --- Matching pack -----------------------------------------------------------

const profile = {
  companyName: "Acme Services LLC",
  naicsCodes: "561720, 561720, 561790",
  certifications: "HUBZone, SDVOSB",
  state: "tx",
  keywords: "janitorial, Janitorial, custodial",
  capacityNotes: "Nightly crews",
};

await test("splitList dedupes case-insensitively", () => {
  assert.deepStrictEqual(matching.splitList("a, A, b,, c "), ["a", "b", "c"]);
  assert.deepStrictEqual(matching.splitList(null), []);
});

await test("NAICS links use the real NAICS filter, not keyword search", () => {
  const pack = matching.buildSearchPack(profile);
  const naicsLinks = pack.filter((l) => l.label.includes("under NAICS"));
  assert.strictEqual(naicsLinks.length, 2, "duplicate NAICS deduped");
  for (const link of naicsLinks) {
    const url = new URL(link.url);
    const code = link.label.split(" ").pop();
    assert.strictEqual(
      url.searchParams.get("sfm[serviceClassificationWrapper][naics][0][key]"),
      code
    );
    assert.strictEqual(url.searchParams.get("sfm[simpleSearch][keywordTags][0][key]"), null);
    assert.ok(link.cta.includes(code));
  }
});

await test("keyword links dedupe and carry per-link labels", () => {
  const pack = matching.buildSearchPack(profile);
  const keywordLinks = pack.filter((l) => l.label.includes("matching"));
  assert.strictEqual(keywordLinks.length, 2);
  assert.ok(keywordLinks[0].cta.includes("janitorial"));
  assert.ok(keywordLinks[1].cta.includes("custodial"));
});

await test("certifications and state become honest filter links", () => {
  const pack = matching.buildSearchPack(profile);
  const setAside = pack.find((l) => l.label.startsWith("Set-aside"));
  assert.ok(setAside);
  const saUrl = new URL(setAside.url);
  const keys = [0, 1].map((i) => saUrl.searchParams.get(`sfm[setAside][${i}][key]`));
  assert.deepStrictEqual(keys.sort(), ["HZC", "SDVOSBC"]);
  assert.ok(setAside.hint.includes("We do not verify certifications"));

  const stateLink = pack.find((l) => l.label.includes("place of performance in TX"));
  assert.ok(stateLink);
  const stUrl = new URL(stateLink.url);
  assert.strictEqual(stUrl.searchParams.get("sfm[placeOfPerformance][state][0][key]"), "TX");
  assert.strictEqual(
    stUrl.searchParams.get("sfm[placeOfPerformance][state][0][value]"),
    "TX - Texas"
  );
});

await test("SBA link points at SBA Connect (SubNet), not the homepage", () => {
  const pack = matching.buildSearchPack(profile);
  const sba = pack[pack.length - 1];
  assert.strictEqual(sba.url, "https://connect.sba.gov/Home/Login");
  assert.strictEqual(sba.cta, "Open SBA Connect (SubNet)");
});

await test("no certifications or state means no filter links invented", () => {
  const pack = matching.buildSearchPack({
    ...profile,
    certifications: "none yet",
    state: null,
  });
  assert.ok(!pack.some((l) => l.label.startsWith("Set-aside")));
  assert.ok(!pack.some((l) => l.label.includes("place of performance")));
  assert.deepStrictEqual(matching.setAsidesForCertifications("none"), []);
  assert.deepStrictEqual(
    matching.setAsidesForCertifications("Women-Owned Small Business").map((s) => s.key),
    ["WOSB"]
  );
  assert.deepStrictEqual(
    matching.setAsidesForCertifications("EDWOSB").map((s) => s.key),
    ["EDWOSB"]
  );
  assert.deepStrictEqual(
    matching.setAsidesForCertifications("8(a), small business").map((s) => s.key),
    ["8A", "SBA"]
  );
});

console.log(`\n${passed} llm/matching tests passed`);
