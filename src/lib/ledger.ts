/**
 * BidReceipt award ledger (server only).
 *
 * Loads the bounded USAspending sample in bidreceipt/data/awards.json by
 * static JSON import so the data is bundled with the server build and is
 * present at runtime on any host. The file is about 1.7 MB; importing it
 * into a client component would ship it to browsers, so only import this
 * module from server code (route handlers, server components).
 *
 * This module is the single ledger implementation. The web pages under
 * src/app/ledger and the MCP tools both consume it; there is no second
 * loader. Counts always come from the awards array itself, never from a
 * header field in the JSON, so a stale header cannot make the limitation
 * statement false (determinism audit D1).
 *
 * Location exposure is city and state only. The source pull contains no
 * street addresses, points of contact, or DUNS numbers, and none are
 * added here.
 */
import rawData from "../../bidreceipt/data/awards.json";

/** One normalized award record from the bounded sample. */
export interface Award {
  awardId: string;
  recipientName: string;
  /** 12-character Unique Entity ID, uppercased. Empty string if unreported. */
  uei: string;
  amountUsd: number;
  agency: string;
  subAgency: string | null;
  /** ISO date (YYYY-MM-DD) as reported, or null. */
  startDate: string | null;
  /** ISO date (YYYY-MM-DD) as reported, or null. */
  endDate: string | null;
  naicsCode: string;
  naicsDescription: string | null;
  description: string | null;
  city: string | null;
  state: string | null;
  contractType: string | null;
}

export interface ContractorSummary {
  uei: string;
  name: string;
  city: string | null;
  state: string | null;
  awardCount: number;
  totalAmountUsd: number;
  agencies: string[];
  naicsCodes: string[];
  latestEndDate: string | null;
}

export interface ContractorDetail extends ContractorSummary {
  awards: Award[];
}

export interface NaicsSummary {
  naicsCode: string;
  description: string | null;
  awardCount: number;
  contractorCount: number;
  totalAmountUsd: number;
  minAmountUsd: number;
  maxAmountUsd: number;
}

export interface SampleMetadata {
  source: string;
  asOf: string;
  awardCount: number;
  sampleLogic: string;
  naicsCodes: string[];
  /** Smallest award amount actually present in this pull. */
  floorAmountUsd: number;
  /** Largest award amount actually present in this pull. */
  ceilingAmountUsd: number;
  limitation: string;
}

interface RawAward {
  "Award ID"?: unknown;
  "Recipient Name"?: unknown;
  "Recipient UEI"?: unknown;
  "Award Amount"?: unknown;
  "Awarding Agency"?: unknown;
  "Awarding Sub Agency"?: unknown;
  "Start Date"?: unknown;
  "End Date"?: unknown;
  NAICS?: { code?: unknown; description?: unknown } | null;
  Description?: unknown;
  recipient_location_city_name?: unknown;
  recipient_location_state_code?: unknown;
  "Contract Award Type"?: unknown;
}

export interface ParsedLedger {
  asOf: string;
  source: string;
  sampleLogic: string;
  naicsDescriptions: Record<string, string>;
  awards: Award[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function normalize(r: RawAward): Award {
  const naics = isPlainObject(r.NAICS) ? r.NAICS : {};
  const amount = r["Award Amount"];
  return {
    awardId: str(r["Award ID"]) ?? "",
    recipientName: str(r["Recipient Name"]) ?? "",
    uei: (str(r["Recipient UEI"]) ?? "").toUpperCase(),
    amountUsd: typeof amount === "number" && Number.isFinite(amount) ? amount : 0,
    agency: str(r["Awarding Agency"]) ?? "",
    subAgency: str(r["Awarding Sub Agency"]),
    startDate: str(r["Start Date"]),
    endDate: str(r["End Date"]),
    naicsCode: str(naics.code) ?? "",
    naicsDescription: str(naics.description),
    description: str(r.Description),
    city: str(r.recipient_location_city_name),
    state: str(r.recipient_location_state_code),
    contractType: str(r["Contract Award Type"]),
  };
}

/**
 * Validate and parse the raw awards JSON shape. Exported for tests.
 * Throws a TypeError naming the broken field when the top-level shape is
 * wrong, instead of silently serving an empty or partial ledger. The
 * header count field, when present, is ignored on purpose: every count
 * in this module is derived from awards.length.
 */
export function parseLedgerData(raw: unknown): ParsedLedger {
  if (!isPlainObject(raw)) {
    throw new TypeError("ledger data must be a JSON object");
  }
  if (!Array.isArray(raw.awards)) {
    throw new TypeError("ledger data awards must be an array");
  }
  const awards: Award[] = raw.awards.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new TypeError(`ledger data awards[${index}] must be an object`);
    }
    return normalize(entry as RawAward);
  });
  const naicsDescriptions: Record<string, string> = {};
  if (raw.naics !== undefined) {
    if (!isPlainObject(raw.naics)) {
      throw new TypeError("ledger data naics must be an object of code to label");
    }
    for (const [code, label] of Object.entries(raw.naics)) {
      if (typeof label !== "string") {
        throw new TypeError(`ledger data naics[${code}] must be a string label`);
      }
      naicsDescriptions[code] = label;
    }
  }
  return {
    asOf: str(raw.as_of) ?? "unknown date",
    source: str(raw.source) ?? "USAspending API",
    sampleLogic: str(raw.sample_logic) ?? "",
    naicsDescriptions,
    awards,
  };
}

const PARSED = parseLedgerData(rawData);
const AWARDS: Award[] = PARSED.awards;

function buildIndex(key: (a: Award) => string): Map<string, Award[]> {
  const map = new Map<string, Award[]>();
  for (const award of AWARDS) {
    const k = key(award);
    if (!k) continue;
    const list = map.get(k);
    if (list) list.push(award);
    else map.set(k, [award]);
  }
  return map;
}

const BY_UEI = buildIndex((a) => a.uei);
const BY_AGENCY = buildIndex((a) => a.agency);
const BY_NAICS = buildIndex((a) => a.naicsCode);

const amounts = AWARDS.map((a) => a.amountUsd);
const FLOOR = amounts.length ? Math.min(...amounts) : 0;
const CEILING = amounts.length ? Math.max(...amounts) : 0;
const AS_OF = PARSED.asOf;

function money(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

/** Display money for web pages. Non-finite input reads as not reported. */
export function formatMoney(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "Not reported";
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

/** "City, ST" label from a city and state pair. Nothing more is exposed. */
export function cityStateLabel(
  city: string | null | undefined,
  state: string | null | undefined
): string {
  if (city && state) return `${city}, ${state}`;
  return state || city || "City and state not reported";
}

/**
 * Honest limitation statement attached to every ledger answer. The sample
 * is bounded and sorted, so absence from it proves nothing.
 */
export const LEDGER_LIMITATION =
  `Bounded sample, not the full market: ${AWARDS.length.toLocaleString("en-US")} USAspending awards ` +
  `across ${BY_NAICS.size} NAICS codes, as of ${AS_OF}. The smallest award in this pull is ` +
  `${money(FLOOR)} and the largest is ${money(CEILING)}, so smaller awards are absent, not just ` +
  "underrepresented. A contractor, agency, or contract missing from this sample may still exist " +
  "and may still hold federal awards. USAspending data also lags behind award actions. " +
  "Verify anything that matters at the official source (USAspending.gov or SAM.gov).";

export function sampleMetadata(): SampleMetadata {
  return {
    source: PARSED.source,
    asOf: AS_OF,
    // From the awards array itself, never the JSON header count.
    awardCount: AWARDS.length,
    sampleLogic: PARSED.sampleLogic,
    naicsCodes: [...BY_NAICS.keys()].sort(),
    floorAmountUsd: FLOOR,
    ceilingAmountUsd: CEILING,
    limitation: LEDGER_LIMITATION,
  };
}

/**
 * The expiry-watch year shown on ledger pages: the calendar year after
 * the sample as-of date, derived from the data rather than hardcoded, so
 * the pages cannot go stale when the sample is refreshed. Returns null
 * when asOf carries no parseable year.
 */
export function expiryYearFromAsOf(asOf: string): number | null {
  const match = asOf.match(/^(\d{4})-\d{2}-\d{2}/);
  if (!match) return null;
  return Number(match[1]) + 1;
}

/** Expiry-watch year for the bundled sample. See expiryYearFromAsOf. */
export function sampleExpiryYear(): number {
  return expiryYearFromAsOf(AS_OF) ?? new Date().getUTCFullYear() + 1;
}

/** Index sizes, mainly for tests and health reporting. */
export function ledgerStats(): {
  awards: number;
  contractors: number;
  agencies: number;
  naicsCodes: number;
} {
  return {
    awards: AWARDS.length,
    contractors: BY_UEI.size,
    agencies: BY_AGENCY.size,
    naicsCodes: BY_NAICS.size,
  };
}

/**
 * The latest award in a set: greatest end date, then greatest start date,
 * then greatest amount. Undated awards sort last. Deterministic for a
 * given input order.
 */
export function latestAward(awards: Award[]): Award | null {
  let best: Award | null = null;
  for (const award of awards) {
    if (!best) {
      best = award;
      continue;
    }
    const byEnd = (award.endDate ?? "").localeCompare(best.endDate ?? "");
    const byStart = (award.startDate ?? "").localeCompare(best.startDate ?? "");
    if (byEnd > 0 || (byEnd === 0 && (byStart > 0 || (byStart === 0 && award.amountUsd > best.amountUsd)))) {
      best = award;
    }
  }
  return best;
}

/**
 * Contractor summary. Name, city, and state all come from the same latest
 * award, so a city from one award is never paired with a state from
 * another (audit B14). Exported for tests.
 */
export function summarizeContractor(uei: string, awards: Award[]): ContractorSummary {
  const latest = latestAward(awards);
  const endDates = awards
    .map((a) => a.endDate)
    .filter((d): d is string => d !== null)
    .sort();
  return {
    uei,
    name: latest ? latest.recipientName : "",
    city: latest ? latest.city : null,
    state: latest ? latest.state : null,
    awardCount: awards.length,
    totalAmountUsd: awards.reduce((sum, a) => sum + a.amountUsd, 0),
    agencies: [...new Set(awards.map((a) => a.agency).filter(Boolean))].sort(),
    naicsCodes: [...new Set(awards.map((a) => a.naicsCode).filter(Boolean))].sort(),
    latestEndDate: endDates.length ? endDates[endDates.length - 1] : null,
  };
}

const NAME_SUFFIX_TOKENS = new Set([
  "INC", "LLC", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LP", "LLP",
  "PC", "PLLC", "DBA", "THE",
]);

/**
 * Normalize a contractor name or search query for matching: uppercase,
 * punctuation removed, common legal suffix tokens dropped, whitespace
 * collapsed. "Acme, Inc." and "ACME" therefore agree, and a query typed
 * without punctuation still finds a punctuated legal name.
 */
export function normalizeContractorName(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token !== "" && !NAME_SUFFIX_TOKENS.has(token))
    .join(" ");
}

/**
 * Search contractors in the sample by normalized name substring or by UEI
 * exact or prefix match. Results are ordered by total award amount in the
 * sample, largest first.
 */
export function searchContractors(query: string, limit = 20): ContractorSummary[] {
  const ueiQuery = query.trim().toUpperCase();
  const nameQuery = normalizeContractorName(query);
  if (!ueiQuery && !nameQuery) return [];
  const cap = Math.min(Math.max(Math.floor(limit) || 20, 1), 50);
  const matches: ContractorSummary[] = [];
  for (const [uei, awards] of BY_UEI) {
    const nameHit =
      nameQuery !== "" &&
      awards.some((a) => normalizeContractorName(a.recipientName).includes(nameQuery));
    if (nameHit || (ueiQuery !== "" && uei.startsWith(ueiQuery))) {
      matches.push(summarizeContractor(uei, awards));
    }
  }
  matches.sort((a, b) => b.totalAmountUsd - a.totalAmountUsd || a.uei.localeCompare(b.uei));
  return matches.slice(0, cap);
}

/** Full sample record for one UEI, or null when absent from the sample. */
export function getContractor(uei: string): ContractorDetail | null {
  const key = uei.trim().toUpperCase();
  const awards = BY_UEI.get(key);
  if (!awards || awards.length === 0) return null;
  const sorted = [...awards].sort((a, b) => b.amountUsd - a.amountUsd);
  return { ...summarizeContractor(key, awards), awards: sorted };
}

/** UEIs of the most frequent contractors in the sample, for static pages. */
export function topContractorUeis(limit = 200): string[] {
  const cap = Math.min(Math.max(Math.floor(limit) || 200, 1), 1000);
  return [...BY_UEI.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, cap)
    .map(([uei]) => uei);
}

/** Awards for one agency name (exact, as reported), largest first. */
export function awardsByAgency(agency: string, limit = 25): Award[] {
  const cap = Math.min(Math.max(Math.floor(limit) || 25, 1), 100);
  const list = BY_AGENCY.get(agency.trim()) ?? [];
  return [...list].sort((a, b) => b.amountUsd - a.amountUsd).slice(0, cap);
}

/** Label for one NAICS code in the sample, or null when not in the sample. */
export function naicsLabel(code: string): string | null {
  const key = code.trim();
  return PARSED.naicsDescriptions[key] ?? BY_NAICS.get(key)?.[0]?.naicsDescription ?? null;
}

/** Awards for one NAICS code in the sample, largest first. */
export function awardsForNaics(code: string, limit = 50): Award[] {
  const cap = Math.min(Math.max(Math.floor(limit) || 50, 1), 500);
  const list = BY_NAICS.get(code.trim()) ?? [];
  return [...list]
    .sort((a, b) => b.amountUsd - a.amountUsd || a.awardId.localeCompare(b.awardId))
    .slice(0, cap);
}

/** Most frequent recipients for one NAICS code in the sample. */
export function topContractorsForNaics(code: string, limit = 20): ContractorSummary[] {
  const cap = Math.min(Math.max(Math.floor(limit) || 20, 1), 100);
  const byUei = new Map<string, Award[]>();
  for (const award of BY_NAICS.get(code.trim()) ?? []) {
    if (!award.uei) continue;
    const list = byUei.get(award.uei);
    if (list) list.push(award);
    else byUei.set(award.uei, [award]);
  }
  return [...byUei.entries()]
    .map(([uei, awards]) => summarizeContractor(uei, awards))
    .sort(
      (a, b) =>
        b.awardCount - a.awardCount ||
        b.totalAmountUsd - a.totalAmountUsd ||
        a.uei.localeCompare(b.uei)
    )
    .slice(0, cap);
}

export interface ExpiringQuery {
  /** 6-digit NAICS code filter. */
  naics?: string;
  /**
   * Calendar year the end date must fall in. When omitted, only contracts
   * ending today or later (UTC) are returned.
   */
  year?: number;
  limit?: number;
}

/**
 * Contracts in the sample sorted by end date, soonest first. End dates
 * are shown as reported; a contract listed here may already have been
 * extended, recompetes are not guaranteed, and absence proves nothing.
 */
export function expiringContracts(query: ExpiringQuery = {}): {
  totalMatching: number;
  contracts: Award[];
} {
  const cap = Math.min(Math.max(Math.floor(query.limit ?? 25) || 25, 1), 100);
  const pool = query.naics ? BY_NAICS.get(query.naics.trim()) ?? [] : AWARDS;
  const today = new Date().toISOString().slice(0, 10);
  const matched = pool.filter((a) => {
    if (!a.endDate) return false;
    if (query.year !== undefined) return a.endDate.startsWith(String(query.year) + "-");
    return a.endDate >= today;
  });
  matched.sort((a, b) => {
    const byDate = (a.endDate ?? "").localeCompare(b.endDate ?? "");
    return byDate !== 0 ? byDate : b.amountUsd - a.amountUsd;
  });
  return { totalMatching: matched.length, contracts: matched.slice(0, cap) };
}

/** Per-NAICS rollup of the sample. */
export function naicsSummary(): NaicsSummary[] {
  const out: NaicsSummary[] = [];
  for (const [code, awards] of BY_NAICS) {
    const amts = awards.map((a) => a.amountUsd);
    out.push({
      naicsCode: code,
      description: PARSED.naicsDescriptions[code] ?? awards[0]?.naicsDescription ?? null,
      awardCount: awards.length,
      contractorCount: new Set(awards.map((a) => a.uei).filter(Boolean)).size,
      totalAmountUsd: amts.reduce((s, n) => s + n, 0),
      minAmountUsd: Math.min(...amts),
      maxAmountUsd: Math.max(...amts),
    });
  }
  out.sort((a, b) => a.naicsCode.localeCompare(b.naicsCode));
  return out;
}
