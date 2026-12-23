/**
 * Connector data layer for opportunity tools.
 *
 * Priority: live SAM.gov API when SAMGOV_API_KEY is configured, otherwise
 * the curated seed dataset. Stale items (response_deadline in the past)
 * are dropped unless the caller explicitly asks for history via
 * include_expired.
 *
 * Keyword semantics, one definition for seed and live (audit B7): the
 * keyword string is split into whole-word tokens. Every token must match
 * (AND semantics), case-insensitively, as a whole word, against the title,
 * summary, description, agency, and category text. A token also matches
 * when any term in its synonym group (KEYWORD_SYNONYMS) appears as a whole
 * word or phrase. Substring matches never count, so the keyword "it" does
 * not match inside "security", and "custodial" does match "janitorial"
 * through the synonym table. Live search applies this exact predicate to
 * records over-fetched from SAM.gov; it never delegates keywords to the
 * API title parameter, which would search the title only.
 *
 * State semantics: a state filter reads only the structured
 * place_of_performance_state field. Title and agency text are never
 * consulted, so "Indiana" in a title or the word "or" in an agency name
 * cannot match IN or OR.
 *
 * Set-aside semantics: filter and record labels both resolve through the
 * canonical map in types.ts and must resolve to the same key. An
 * unrecognized filter label matches only records whose label is identical
 * after normalization; it never substring-matches.
 *
 * Degraded semantics (audit B14): when live SAM.gov is configured but the
 * call fails, or a detail lookup misses live and is answered from seed,
 * the result carries degraded: true so the caller can say the data is
 * sample data, not live. When no key is configured, seed is the intended
 * mode and degraded is false; data_source still says "seed".
 */
import { isConfigured, samgovSearch, samgovGetDetail } from "./samgov";
import { SEED_OPPORTUNITIES, type SeedOpportunity } from "./seed-opportunities";
import {
  canonicalSetAside,
  normalizeSetAsideText,
  type Opportunity,
  type OpportunityDetail,
  type OpportunityFilters,
} from "./types";

/** State name to code, for normalizing filter input and seed place text. */
const STATE_NAMES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS",
  kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA",
  michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND",
  ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX",
  utah: "UT", vermont: "VT", virginia: "VA", washington: "WA",
  "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
  "district of columbia": "DC", "puerto rico": "PR", guam: "GU",
  "virgin islands": "VI", "american samoa": "AS",
};

const STATE_CODES = new Set(Object.values(STATE_NAMES));

/** Normalize a state filter (code or full name) to a 2-letter code. */
export function normalizeStateCode(state: string): string | null {
  const trimmed = state.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    const code = trimmed.toUpperCase();
    return STATE_CODES.has(code) ? code : null;
  }
  return STATE_NAMES[trimmed.toLowerCase()] ?? null;
}

/**
 * Parse the structured state from a seed place-of-performance string.
 * Only this field is read, never the title or agency. Accepts "TX",
 * "Texas", "Denton, TX", and "Denton, TX 76209" (the ZIP is read only to
 * locate the state and is never returned).
 */
export function parsePlaceState(place: string | null | undefined): string | null {
  if (!place) return null;
  const trimmed = place.trim();
  const byName = STATE_NAMES[trimmed.toLowerCase()];
  if (byName) return byName;
  const codeMatch = trimmed.match(/(?:^|,\s*)([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/);
  if (codeMatch) {
    const code = codeMatch[1].toUpperCase();
    if (STATE_CODES.has(code)) return code;
  }
  const nameMatch = trimmed.match(/,\s*([A-Za-z ]+?)(?:\s+\d{5}(?:-\d{4})?)?\s*$/);
  if (nameMatch) return STATE_NAMES[nameMatch[1].trim().toLowerCase()] ?? null;
  return null;
}

/** Strip any trailing ZIP from a place label. City and state only. */
export function stripPlaceZip(place: string | null | undefined): string | null {
  if (!place) return null;
  const stripped = place.replace(/\s+\d{5}(?:-\d{4})?\s*$/, "").trim();
  return stripped === "" ? null : stripped;
}

/**
 * Scrub point-of-contact details out of seed free text. Some curated seed
 * summaries embed contact emails, phone numbers, and ZIP codes; the
 * connector exposes city and state only, so those patterns are redacted
 * deterministically before any seed text is returned. Exported for tests.
 */
export function scrubSeedText(text: string | null): string | null {
  if (!text) return null;
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[contact redacted]")
    .replace(/\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/g, "[contact redacted]")
    .replace(/\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/g, "$1");
}

function seedToDetail(s: SeedOpportunity): OpportunityDetail {
  const unavailable: string[] = ["contacts"];
  if (!s.summary) unavailable.push("summary");
  if (!s.description) unavailable.push("description");
  if (!s.requirements) unavailable.push("requirements");
  if (!s.submission_method) unavailable.push("submission_method");
  unavailable.push("amendments");
  if (!s.contract_type) unavailable.push("contract_type");
  if (!s.category) unavailable.push("category");
  return {
    notice_id: s.notice_id,
    title: s.title,
    agency: s.agency,
    office: s.office,
    notice_type: s.notice_type,
    posted_date: s.posted_date,
    response_deadline: s.response_deadline,
    naics: s.naics,
    set_aside: s.set_aside,
    set_aside_code: canonicalSetAside(s.set_aside),
    place_of_performance: stripPlaceZip(s.place_of_performance),
    place_of_performance_state: parsePlaceState(s.place_of_performance),
    contract_type: s.contract_type,
    detail_url: s.detail_url,
    summary: scrubSeedText(s.summary),
    description: scrubSeedText(s.description),
    requirements: scrubSeedText(s.requirements),
    submission_method: s.submission_method,
    // Guardrail: seed contact strings name people with emails and phone
    // numbers. Points of contact are never exposed, from any source.
    contacts: null,
    amendments: null,
    category: s.category,
    source: "seed",
    last_verified_at: s.last_verified_at,
    unavailable_fields: unavailable,
  };
}

const todayIso = () => new Date().toISOString().slice(0, 10);

function isStale(o: OpportunityDetail, today: string): boolean {
  return Boolean(o.response_deadline && o.response_deadline < today);
}

/**
 * Small closed synonym table for keyword matching. Each group lists terms
 * that satisfy one another. Keep this table small and obvious; open-ended
 * vocabulary expansion belongs to the calling agent, not this server.
 */
export const KEYWORD_SYNONYMS: string[][] = [
  ["custodial", "janitorial"],
  ["cybersecurity", "cyber security", "infosec"],
  ["it", "information technology"],
  ["landscaping", "grounds maintenance", "groundskeeping"],
  ["security guard", "guard services"],
  ["catering", "food service", "food services"],
  ["healthcare", "health care", "medical"],
  ["software", "application development"],
  ["staffing", "personnel services"],
  ["translation", "interpretation", "language services"],
];

const SYNONYM_INDEX: Map<string, string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const group of KEYWORD_SYNONYMS) {
    for (const term of group) map.set(term, group);
  }
  return map;
})();

/** Split text into lowercase whole-word tokens. Hyphens split words. */
export function keywordTokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function termMatches(term: string, haystackTokens: string[], haystackSet: Set<string>): boolean {
  const termTokens = keywordTokens(term);
  if (termTokens.length === 1) return haystackSet.has(termTokens[0]);
  // Multi-word synonym phrase: the token sequence must appear in order.
  outer: for (let i = 0; i + termTokens.length <= haystackTokens.length; i++) {
    for (let j = 0; j < termTokens.length; j++) {
      if (haystackTokens[i + j] !== termTokens[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * The one keyword predicate, shared by seed and live. Every keyword token
 * must match as a whole word (or through its synonym group) in the
 * opportunity text. Exported for tests.
 */
export function matchesKeywords(o: OpportunityDetail, keywords: string): boolean {
  const wanted = keywordTokens(keywords);
  if (wanted.length === 0) return true;
  const haystack = keywordTokens(
    [o.title, o.summary, o.description, o.agency, o.category]
      .filter((part): part is string => Boolean(part))
      .join(" ")
  );
  const haystackSet = new Set(haystack);
  return wanted.every((token) => {
    const group = SYNONYM_INDEX.get(token) ?? [token];
    return group.some((term) => termMatches(term, haystack, haystackSet));
  });
}

/**
 * The one filter predicate, shared by seed and live. Exported for tests.
 * `today` is injectable so date behavior is deterministic under test.
 */
export function matchesFilters(
  o: OpportunityDetail,
  f: OpportunityFilters,
  today: string = todayIso()
): boolean {
  if (!f.include_expired && isStale(o, today)) return false;
  if (f.keywords && !matchesKeywords(o, f.keywords)) return false;
  if (f.naics && f.naics.length) {
    const set = new Set(f.naics.map((n) => n.trim()));
    if (!o.naics || !set.has(o.naics)) return false;
  }
  if (f.set_aside) {
    const wanted = canonicalSetAside(f.set_aside);
    if (wanted) {
      if (o.set_aside_code !== wanted) return false;
    } else if (
      !o.set_aside ||
      normalizeSetAsideText(o.set_aside) !== normalizeSetAsideText(f.set_aside)
    ) {
      return false;
    }
  }
  if (f.state) {
    const code = normalizeStateCode(f.state);
    // An unrecognized state code matches nothing. It never falls back to
    // searching title or agency text.
    if (!code || o.place_of_performance_state !== code) return false;
  }
  if (f.agency) {
    // Agency is a name-fragment filter by design (see the tool schema).
    // Live records were already narrowed upstream by organizationName;
    // this check also covers the office name so a sub-tier match is kept.
    const needle = f.agency.trim().toLowerCase();
    const hay = [o.agency, o.office].filter(Boolean).join(" ").toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  if (f.posted_within_days && f.posted_within_days > 0) {
    const cutoff = new Date(Date.parse(today) - f.posted_within_days * 86400000)
      .toISOString()
      .slice(0, 10);
    if (!o.posted_date || o.posted_date < cutoff) return false;
  }
  if (f.due_within_days && f.due_within_days > 0) {
    const cutoff = new Date(Date.parse(today) + f.due_within_days * 86400000)
      .toISOString()
      .slice(0, 10);
    if (!o.response_deadline || o.response_deadline > cutoff || o.response_deadline < today) {
      return false;
    }
  }
  return true;
}

/** Soonest deadline first, undated last, notice_id as the stable tie-break. */
export function sortOpportunities(list: OpportunityDetail[]): OpportunityDetail[] {
  return [...list].sort((a, b) => {
    const byDeadline = (a.response_deadline ?? "9999-12-31").localeCompare(
      b.response_deadline ?? "9999-12-31"
    );
    return byDeadline !== 0 ? byDeadline : a.notice_id.localeCompare(b.notice_id);
  });
}

function applyFilters(all: OpportunityDetail[], f: OpportunityFilters): OpportunityDetail[] {
  const limit = Math.min(Math.max(f.limit ?? 10, 1), 50);
  return sortOpportunities(all.filter((o) => matchesFilters(o, f))).slice(0, limit);
}

function toSummary(o: OpportunityDetail): Opportunity {
  const {
    notice_id, title, agency, posted_date, response_deadline, naics, set_aside,
    set_aside_code, place_of_performance, place_of_performance_state,
    contract_type, detail_url, summary,
  } = o;
  return {
    notice_id, title, agency, posted_date, response_deadline, naics, set_aside,
    set_aside_code, place_of_performance, place_of_performance_state,
    contract_type, detail_url, summary,
  };
}

/** Which upstream serves requests right now: live API or seed dataset. */
export function dataSource(): "samgov" | "seed" {
  return isConfigured() ? "samgov" : "seed";
}

export interface SearchOutcome {
  source: "samgov" | "seed";
  results: Opportunity[];
  /** True when seed answered because live SAM.gov failed. See header. */
  degraded: boolean;
  /**
   * Present on live searches whose bounded scan did not cover every
   * upstream record. Matches beyond the scan bound may exist.
   */
  bounded_scan?: { scanned: number; total_records: number | null };
}

export async function searchOpportunities(f: OpportunityFilters): Promise<SearchOutcome> {
  if (dataSource() === "samgov") {
    try {
      const live = await samgovSearch(
        {
          naics: f.naics,
          set_aside: f.set_aside,
          state: f.state ? normalizeStateCode(f.state) ?? f.state : undefined,
          agency: f.agency,
          posted_within_days: f.posted_within_days,
          due_within_days: f.due_within_days,
          limit: f.limit,
        },
        // The full local predicate runs on every scanned record, so the
        // upstream push-down and the local check can never disagree about
        // what a filter means.
        (o) => matchesFilters(o, f)
      );
      const limit = Math.min(Math.max(f.limit ?? 10, 1), 50);
      return {
        source: "samgov",
        results: sortOpportunities(live.opportunities).slice(0, limit).map(toSummary),
        degraded: false,
        ...(live.truncated
          ? { bounded_scan: { scanned: live.scanned, total_records: live.totalRecords } }
          : {}),
      };
    } catch (err) {
      console.error("[connector] SAM.gov search failed, falling back to seed:", err);
      const seed = SEED_OPPORTUNITIES.map(seedToDetail);
      return { source: "seed", results: applyFilters(seed, f).map(toSummary), degraded: true };
    }
  }
  const seed = SEED_OPPORTUNITIES.map(seedToDetail);
  return { source: "seed", results: applyFilters(seed, f).map(toSummary), degraded: false };
}

export interface DetailOutcome {
  source: "samgov" | "seed";
  detail: OpportunityDetail | null;
  /** True when seed answered after live SAM.gov was configured. */
  degraded: boolean;
}

export async function getOpportunityDetail(noticeId: string): Promise<DetailOutcome> {
  if (dataSource() === "samgov") {
    try {
      const hit = await samgovGetDetail(noticeId);
      if (hit) return { source: "samgov", detail: hit, degraded: false };
      const seed = SEED_OPPORTUNITIES.find((s) => s.notice_id === noticeId);
      if (seed) return { source: "seed", detail: seedToDetail(seed), degraded: true };
      return { source: "samgov", detail: null, degraded: false };
    } catch (err) {
      console.error("[connector] SAM.gov detail failed, falling back to seed:", err);
      const seed = SEED_OPPORTUNITIES.find((s) => s.notice_id === noticeId);
      return {
        source: "seed",
        detail: seed ? seedToDetail(seed) : null,
        degraded: true,
      };
    }
  }
  const seed = SEED_OPPORTUNITIES.find((s) => s.notice_id === noticeId);
  return { source: "seed", detail: seed ? seedToDetail(seed) : null, degraded: false };
}
