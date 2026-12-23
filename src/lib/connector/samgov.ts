/**
 * SAM.gov Contract Opportunities API client.
 *
 * GET https://api.sam.gov/opportunities/v2/search
 *
 * Configured but keyless: there is no SAMGOV_API_KEY yet, so
 * `isConfigured()` returns false and the data layer serves the curated seed
 * dataset instead. When a key is added to the Railway service env, this
 * client is used directly with no code changes.
 *
 * Filter strategy (determinism audit B7): every filter the API supports is
 * pushed upstream so filtering never happens only on a truncated page.
 * Supported upstream: typeOfSetAside (one canonical code), organizationName
 * (agency), state (place of performance), postedFrom/postedTo (required by
 * the API, MM/dd/yyyy, at most one year apart), rdlfrom/rdlto (response
 * deadline window), and ncode when exactly one NAICS code is given.
 * Keywords are deliberately NOT pushed to the API title parameter: the
 * documented keyword semantics (see opportunities.ts) search more than the
 * title and expand a small synonym table, which a title-only upstream
 * filter would silently narrow. Instead the search over-fetches and
 * paginates to a bounded scan cap, applying the caller's accept predicate
 * to each record, and reports when the scan was truncated.
 *
 * Detail honesty (audit B14): the search response carries no description
 * text (the description field is a URL to a separate resource), no
 * requirements, no submission method, and no amendments. Those fields are
 * returned null and named in unavailable_fields. Summary is null for live
 * records rather than a slice of a URL. Points of contact, street
 * addresses, and ZIP codes are never exposed: city and state only.
 *
 * Public API docs: https://open.gsa.gov/api/get-opportunities-public-api/
 */
import {
  canonicalSetAside,
  SET_ASIDE_CANONICAL,
  type OpportunityDetail,
} from "./types";

const SEARCH_URL = "https://api.sam.gov/opportunities/v2/search";

/** Records requested per upstream page. The API maximum is 1000. */
export const SAM_PAGE_SIZE = 250;
/** Hard bound on upstream pages per search, so one call stays bounded. */
export const SAM_MAX_PAGES = 4;
/** Hard bound on records scanned per search (page size times max pages). */
export const SAM_MAX_SCAN = SAM_PAGE_SIZE * SAM_MAX_PAGES;
/** Total attempts per upstream request, including the first. */
export const SAM_MAX_ATTEMPTS = 3;

/** True when a SAM.gov API key is present in the environment. */
export function isConfigured(): boolean {
  return Boolean(process.env.SAMGOV_API_KEY && process.env.SAMGOV_API_KEY.trim().length > 0);
}

interface SamOpp {
  noticeId?: string;
  title?: string;
  department?: string;
  subTier?: string;
  office?: string;
  fullParentPathName?: string;
  postedDate?: string;
  responseDeadLine?: string;
  naicsCode?: string;
  typeOfSetAsideDescription?: string;
  typeOfSetAside?: string;
  setAside?: string;
  setAsideCode?: string;
  type?: string | { value?: string; description?: string };
  placeOfPerformance?: {
    city?: { name?: string };
    state?: { code?: string; name?: string };
    zip?: string;
    country?: { code?: string; name?: string };
  } | null;
  uiLink?: string;
  description?: string;
  pointOfContact?: unknown;
  additionalInfoLink?: string;
}

/** SAM sometimes returns the literal string "null" for empty fields. */
function clean(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" || trimmed.toLowerCase() === "null" ? null : trimmed;
}

function placeOfPerformance(place: SamOpp["placeOfPerformance"]): {
  label: string | null;
  state: string | null;
} {
  if (!place) return { label: null, state: null };
  const city = clean(place.city?.name);
  const stateCode = clean(place.state?.code)?.toUpperCase() ?? null;
  const stateName = clean(place.state?.name);
  // City and state only. Street address and ZIP are never read out.
  const bits = [city, stateCode ?? stateName].filter(Boolean);
  return { label: bits.length ? bits.join(", ") : null, state: stateCode };
}

function detailUrl(o: SamOpp): string | null {
  const link = clean(o.uiLink);
  if (link) return link;
  if (o.noticeId) return `https://sam.gov/opp/${o.noticeId}/view`;
  return null;
}

/**
 * Map one raw SAM record to the connector detail shape. Exported for tests.
 * Fields the search response does not contain are null and named in
 * unavailable_fields; nothing is synthesized.
 */
export function mapSamOpportunity(o: SamOpp): OpportunityDetail {
  const pathParts = clean(o.fullParentPathName)
    ?.split(".")
    .map((part) => part.trim())
    .filter(Boolean);
  const agencyParts = [clean(o.department), clean(o.subTier)].filter(Boolean);
  const agency =
    agencyParts.length > 0
      ? agencyParts.join(", ")
      : pathParts && pathParts.length > 0
        ? pathParts.slice(0, 2).join(", ")
        : null;
  const office = clean(o.office) ?? pathParts?.[2] ?? null;
  const noticeType =
    typeof o.type === "string" ? clean(o.type) : clean(o.type?.description) ?? clean(o.type?.value);
  const setAsideCode = canonicalSetAside(
    clean(o.typeOfSetAside) ?? clean(o.setAsideCode) ?? clean(o.typeOfSetAsideDescription) ?? clean(o.setAside)
  );
  const setAside =
    clean(o.typeOfSetAsideDescription) ??
    clean(o.setAside) ??
    (setAsideCode ? SET_ASIDE_CANONICAL[setAsideCode].description : null);
  const place = placeOfPerformance(o.placeOfPerformance);
  return {
    notice_id: o.noticeId ?? "",
    title: clean(o.title) ?? "",
    agency,
    office,
    notice_type: noticeType,
    posted_date: o.postedDate ? o.postedDate.slice(0, 10) : null,
    response_deadline: o.responseDeadLine ? o.responseDeadLine.slice(0, 10) : null,
    naics: clean(o.naicsCode),
    set_aside: setAside,
    set_aside_code: setAsideCode,
    place_of_performance: place.label,
    place_of_performance_state: place.state,
    contract_type: null,
    detail_url: detailUrl(o),
    // The SAM description field is a URL to a separate resource, not text.
    // Returning a slice of it as a summary would be a link dressed as prose.
    summary: null,
    description: null,
    requirements: null,
    submission_method: null,
    // Guardrail: points of contact are never exposed. City and state only.
    contacts: null,
    amendments: null,
    category: null,
    source: "samgov",
    last_verified_at: new Date().toISOString(),
    unavailable_fields: [
      "summary",
      "description",
      "requirements",
      "submission_method",
      "contacts",
      "amendments",
      "contract_type",
      "category",
    ],
  };
}

export interface SamSearchParams {
  naics?: string[];
  set_aside?: string;
  state?: string;
  agency?: string;
  posted_within_days?: number;
  due_within_days?: number;
  /** Matches wanted. Pagination stops early once this many are accepted. */
  limit?: number;
  /** Injectable clock for tests. */
  now?: Date;
}

/** Format a date the way the SAM API requires: MM/dd/yyyy (UTC). */
export function samDate(date: Date): string {
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${mm}/${dd}/${date.getUTCFullYear()}`;
}

/**
 * Build the upstream query parameters for one page. Exported for tests.
 * postedFrom and postedTo are mandatory in the API and at most one year
 * apart, so they are always sent: the caller's posted window when given,
 * otherwise the widest window the API allows (364 days back). That means
 * live search covers notices posted within the last year; the tool
 * description says so.
 */
export function buildSamSearchParams(p: SamSearchParams, offset: number): Record<string, string> {
  const now = p.now ?? new Date();
  const postedDays = Math.min(Math.max(p.posted_within_days ?? 364, 1), 364);
  const params: Record<string, string> = {
    limit: String(SAM_PAGE_SIZE),
    offset: String(offset),
    // Presolicitation, combined synopsis, sources sought, special notice,
    // solicitation. Award notices and justifications are not biddable.
    ptype: "p,k,r,s,o",
    postedFrom: samDate(new Date(now.getTime() - postedDays * 86400000)),
    postedTo: samDate(now),
  };
  if (p.naics && p.naics.length === 1) params.ncode = p.naics[0];
  const setAsideKey = canonicalSetAside(p.set_aside);
  const samCode = setAsideKey ? SET_ASIDE_CANONICAL[setAsideKey].samCode : null;
  if (samCode) params.typeOfSetAside = samCode;
  if (p.state) params.state = p.state.toUpperCase();
  if (p.agency) params.organizationName = p.agency;
  if (p.due_within_days && p.due_within_days > 0) {
    params.rdlfrom = samDate(now);
    params.rdlto = samDate(new Date(now.getTime() + p.due_within_days * 86400000));
  }
  return params;
}

export interface SamFetchDeps {
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One upstream GET with bounded retry on 429 and 5xx only. At most
 * SAM_MAX_ATTEMPTS attempts, backoff 250ms then 750ms, honoring a
 * Retry-After header up to a 5 second cap. Other statuses fail at once.
 * The error carries the status and a short body snippet for diagnosis;
 * the request URL (which contains the API key) is never included.
 */
export async function samFetchWithRetry(
  url: string,
  deps: SamFetchDeps = {}
): Promise<{ opportunitiesData?: SamOpp[]; totalRecords?: number }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= SAM_MAX_ATTEMPTS; attempt++) {
    const res = await fetchFn(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      return (await res.json()) as { opportunitiesData?: SamOpp[]; totalRecords?: number };
    }
    const body = await res.text().catch(() => "");
    lastError = new Error(
      `SAM.gov API error: ${res.status}${body ? ` ${body.slice(0, 200)}` : ""}`
    );
    const retryable = res.status === 429 || (res.status >= 500 && res.status <= 599);
    if (!retryable || attempt === SAM_MAX_ATTEMPTS) throw lastError;
    const retryAfter = Number(res.headers.get("retry-after"));
    const backoff = attempt === 1 ? 250 : 750;
    const wait =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 5000)
        : backoff;
    await sleepFn(wait);
  }
  throw lastError ?? new Error("SAM.gov API error: unknown");
}

async function samFetch(
  params: Record<string, string>,
  deps: SamFetchDeps = {}
): Promise<{ opportunitiesData?: SamOpp[]; totalRecords?: number }> {
  const apiKey = process.env.SAMGOV_API_KEY!.trim();
  const qs = new URLSearchParams({ api_key: apiKey, ...params });
  return samFetchWithRetry(`${SEARCH_URL}?${qs.toString()}`, deps);
}

export interface SamSearchResult {
  /** Records accepted by the caller's predicate, in upstream order. */
  opportunities: OpportunityDetail[];
  /** Total upstream records matching the pushed filters, when reported. */
  totalRecords: number | null;
  /** Records actually scanned across all fetched pages. */
  scanned: number;
  /**
   * True when the bounded scan stopped before covering every upstream
   * record, so matches beyond the scan bound may exist. Callers must
   * surface this rather than presenting the result as exhaustive.
   */
  truncated: boolean;
}

/**
 * Search live SAM.gov opportunities. Only called when isConfigured() is
 * true. Pages are fetched until the accept predicate has matched `limit`
 * records, the upstream result set is exhausted, or the bounded scan cap
 * (SAM_MAX_PAGES pages) is reached, whichever comes first.
 */
export async function samgovSearch(
  p: SamSearchParams,
  accept: (o: OpportunityDetail) => boolean = () => true,
  deps: SamFetchDeps = {}
): Promise<SamSearchResult> {
  const want = Math.min(Math.max(p.limit ?? 10, 1), 50);
  const accepted: OpportunityDetail[] = [];
  let scanned = 0;
  let totalRecords: number | null = null;
  let truncated = false;
  for (let page = 0; page < SAM_MAX_PAGES; page++) {
    const data = await samFetch(buildSamSearchParams(p, page), deps);
    const rows = data.opportunitiesData ?? [];
    if (typeof data.totalRecords === "number") totalRecords = data.totalRecords;
    scanned += rows.length;
    for (const row of rows) {
      const mapped = mapSamOpportunity(row);
      if (accept(mapped)) accepted.push(mapped);
    }
    const exhausted =
      rows.length < SAM_PAGE_SIZE || (totalRecords !== null && scanned >= totalRecords);
    if (exhausted) break;
    if (accepted.length >= want) {
      // Enough matches, but unscanned upstream records remain, so a
      // soonest-deadline ordering over the full set is not guaranteed.
      truncated = true;
      break;
    }
    if (page === SAM_MAX_PAGES - 1) truncated = true;
  }
  return { opportunities: accepted, totalRecords, scanned, truncated };
}

/** Fetch full detail for one notice from SAM.gov by noticeId. */
export async function samgovGetDetail(
  noticeId: string,
  deps: SamFetchDeps = {},
  now: Date = new Date()
): Promise<OpportunityDetail | null> {
  // postedFrom and postedTo are mandatory in the API, so the first lookup
  // uses the widest allowed window. A notice posted earlier than that can
  // still be active, so a miss retries once without the date window.
  const windowed = await samFetch(
    {
      noticeid: noticeId,
      limit: "1",
      offset: "0",
      postedFrom: samDate(new Date(now.getTime() - 364 * 86400000)),
      postedTo: samDate(now),
    },
    deps
  );
  const hit = (windowed.opportunitiesData ?? [])[0];
  if (hit) return mapSamOpportunity(hit);
  const unwindowed = await samFetch({ noticeid: noticeId, limit: "1", offset: "0" }, deps);
  const retryHit = (unwindowed.opportunitiesData ?? [])[0];
  return retryHit ? mapSamOpportunity(retryHit) : null;
}
