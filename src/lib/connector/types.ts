/**
 * Shared types and the FTC-safe disclaimer for the BidReceipt MCP connector.
 *
 * Product rules (from repo README): never imply SAM.gov registration costs
 * money; never ask for, store, or use SAM.gov/Login.gov credentials; no
 * win/award/revenue/profit claims; no government affiliation claims.
 * Location exposure is city and state only: no street address, ZIP code,
 * or point of contact is ever returned by the connector.
 */

/** Canonical opportunity shape returned by the connector tools. */
export interface Opportunity {
  notice_id: string;
  title: string;
  agency: string | null;
  posted_date: string | null;
  response_deadline: string | null;
  naics: string | null;
  /** Set-aside description as reported by the source, or null. */
  set_aside: string | null;
  /** Canonical set-aside key (see SET_ASIDE_CANONICAL), or null if unmapped. */
  set_aside_code: SetAsideKey | null;
  /** City and state only, for example "Denton, TX". Never a ZIP or street. */
  place_of_performance: string | null;
  /**
   * Structured place-of-performance state code (for example "TX"), parsed
   * only from the source place field. State filtering reads this field and
   * nothing else, so a state name or code inside a title or agency name
   * can never produce a state match.
   */
  place_of_performance_state: string | null;
  contract_type: string | null;
  detail_url: string | null;
  summary: string | null;
}

/** Full detail shape for get_opportunity_details. */
export interface OpportunityDetail extends Opportunity {
  office: string | null;
  notice_type: string | null;
  description: string | null;
  requirements: string | null;
  submission_method: string | null;
  /** Always null. Points of contact are never exposed. */
  contacts: string | null;
  amendments: string | null;
  category: string | null;
  source: "samgov" | "seed";
  last_verified_at: string | null;
  /**
   * Detail fields this source does not provide, named explicitly so a
   * caller never has to guess whether a null means "none" or "unknown".
   * Every field listed here is null in this record. Contacts are always
   * listed: they are withheld by policy, not missing by accident.
   */
  unavailable_fields: string[];
}

/** Filters accepted by search_opportunities. */
export interface OpportunityFilters {
  keywords?: string;
  naics?: string[];
  set_aside?: string;
  state?: string;
  agency?: string;
  posted_within_days?: number;
  due_within_days?: number;
  limit?: number;
  include_expired?: boolean;
}

/**
 * Canonical set-aside keys. One key per SAM.gov typeOfSetAside code, so a
 * canonical filter maps to exactly one upstream code. Competitive and
 * sole-source variants are distinct keys on purpose: a search for "SDVOSB"
 * means the competitive SDVOSB set-aside, not a sole-source award to one
 * named firm. Use the sole-source alias (for example "SDVOSB sole source")
 * to search those notices.
 */
export type SetAsideKey =
  | "small_business"
  | "partial_small_business"
  | "8a"
  | "8a_sole_source"
  | "hubzone"
  | "hubzone_sole_source"
  | "sdvosb"
  | "sdvosb_sole_source"
  | "wosb"
  | "wosb_sole_source"
  | "edwosb"
  | "edwosb_sole_source"
  | "vosb"
  | "vosb_sole_source"
  | "local_area"
  | "indian_economic_enterprise"
  | "indian_small_business_economic_enterprise"
  | "buy_indian"
  | "none";

export interface SetAsideCanonical {
  /** SAM.gov typeOfSetAside request code, or null when none exists. */
  samCode: string | null;
  /** Human-readable description used when the source gives only a code. */
  description: string;
  /** Normalized alias strings that resolve to this key. */
  aliases: string[];
}

/**
 * The single canonical set-aside map. Aliases are stored normalized:
 * lowercased, punctuation removed, whitespace collapsed (see
 * normalizeSetAsideText). SAM codes follow the GSA Get Opportunities
 * Public API set-aside value table.
 */
export const SET_ASIDE_CANONICAL: Record<SetAsideKey, SetAsideCanonical> = {
  small_business: {
    samCode: "SBA",
    description: "Total Small Business Set-Aside (FAR 19.5)",
    aliases: [
      "sba",
      "small business",
      "small business set aside",
      "total small business",
      "total small business set aside",
      "total small business set aside far 19 5",
    ],
  },
  partial_small_business: {
    samCode: "SBP",
    description: "Partial Small Business Set-Aside (FAR 19.5)",
    aliases: [
      "sbp",
      "partial small business",
      "partial small business set aside",
      "partial small business set aside far 19 5",
    ],
  },
  "8a": {
    samCode: "8A",
    description: "8(a) Set-Aside (FAR 19.8)",
    aliases: ["8a", "8 a", "sba 8a", "sba 8 a", "8a set aside", "8 a set aside", "8a competitive"],
  },
  "8a_sole_source": {
    samCode: "8AN",
    description: "8(a) Sole Source (FAR 19.8)",
    aliases: ["8an", "8a sole source", "8 a sole source"],
  },
  hubzone: {
    samCode: "HZC",
    description: "Historically Underutilized Business (HUBZone) Set-Aside (FAR 19.13)",
    aliases: [
      "hzc",
      "hubzone",
      "hub zone",
      "historically underutilized business",
      "historically underutilized business hubzone set aside",
      "hubzone set aside",
    ],
  },
  hubzone_sole_source: {
    samCode: "HZS",
    description: "Historically Underutilized Business (HUBZone) Sole Source (FAR 19.13)",
    aliases: ["hzs", "hubzone sole source", "hub zone sole source"],
  },
  sdvosb: {
    samCode: "SDVOSBC",
    description: "Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)",
    aliases: [
      "sdvosb",
      "sdvosbc",
      "service disabled veteran owned small business",
      "service disabled veteran owned",
      "sba certified service disabled veteran owned small business sdvosb",
    ],
  },
  sdvosb_sole_source: {
    samCode: "SDVOSBS",
    description: "Service-Disabled Veteran-Owned Small Business (SDVOSB) Sole Source (FAR 19.14)",
    aliases: ["sdvosbs", "sdvosb sole source", "service disabled veteran owned sole source"],
  },
  wosb: {
    samCode: "WOSB",
    description: "Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)",
    aliases: [
      "wosb",
      "women owned small business",
      "woman owned small business",
      "sba certified women owned small business wosb",
      "women owned small business wosb program set aside",
    ],
  },
  wosb_sole_source: {
    samCode: "WOSBSS",
    description: "Women-Owned Small Business (WOSB) Program Sole Source (FAR 19.15)",
    aliases: ["wosbss", "wosb sole source", "women owned sole source"],
  },
  edwosb: {
    samCode: "EDWOSB",
    description: "Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)",
    aliases: [
      "edwosb",
      "economically disadvantaged women owned small business",
      "economically disadvantaged wosb",
    ],
  },
  edwosb_sole_source: {
    samCode: "EDWOSBSS",
    description: "Economically Disadvantaged WOSB (EDWOSB) Program Sole Source (FAR 19.15)",
    aliases: ["edwosbss", "edwosb sole source"],
  },
  vosb: {
    samCode: "VSA",
    description: "Veteran-Owned Small Business Set-Aside (specific to Department of Veterans Affairs)",
    aliases: ["vsa", "vosb", "veteran owned small business", "veteran owned"],
  },
  vosb_sole_source: {
    samCode: "VSS",
    description: "Veteran-Owned Small Business Sole Source (specific to Department of Veterans Affairs)",
    aliases: ["vss", "vosb sole source", "veteran owned sole source"],
  },
  local_area: {
    samCode: "LAS",
    description: "Local Area Set-Aside (FAR 26.2)",
    aliases: ["las", "local area", "local area set aside"],
  },
  indian_economic_enterprise: {
    samCode: "IEE",
    description: "Indian Economic Enterprise (IEE) Set-Aside (specific to Department of Interior)",
    aliases: ["iee", "indian economic enterprise"],
  },
  indian_small_business_economic_enterprise: {
    samCode: "ISBEE",
    description:
      "Indian Small Business Economic Enterprise (ISBEE) Set-Aside (specific to Department of Interior)",
    aliases: ["isbee", "indian small business economic enterprise"],
  },
  buy_indian: {
    samCode: "BICiv",
    description: "Buy Indian Set-Aside (specific to Department of Health and Human Services, Indian Health Services)",
    aliases: ["biciv", "buy indian", "buy indian set aside"],
  },
  none: {
    samCode: null,
    description: "No set-aside",
    aliases: ["none", "no set aside", "unrestricted", "full and open", "full and open competition"],
  },
};

/** Normalize set-aside text for alias lookup: lowercase, punctuation to space. */
export function normalizeSetAsideText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const SET_ASIDE_ALIAS_INDEX: Map<string, SetAsideKey> = (() => {
  const map = new Map<string, SetAsideKey>();
  for (const [key, entry] of Object.entries(SET_ASIDE_CANONICAL) as Array<
    [SetAsideKey, SetAsideCanonical]
  >) {
    map.set(normalizeSetAsideText(key.replace(/_/g, " ")), key);
    if (entry.samCode) map.set(normalizeSetAsideText(entry.samCode), key);
    for (const alias of entry.aliases) map.set(alias, key);
  }
  return map;
})();

/**
 * Resolve any set-aside spelling (filter input, SAM description, SAM code,
 * seed label) to its canonical key, or null when it is not a known
 * set-aside. Matching is exact after normalization, never substring, so
 * "SDVOSB" and "Service-Disabled Veteran-Owned Small Business (SDVOSB)"
 * agree while an unrecognized string matches nothing by accident. A
 * trailing parenthetical acronym is retried on its own, and a trailing
 * "set aside" or "program set aside" suffix is retried without it, because
 * source descriptions vary that way.
 */
export function canonicalSetAside(value: string | null | undefined): SetAsideKey | null {
  if (!value) return null;
  const normalized = normalizeSetAsideText(value);
  if (!normalized) return null;
  const direct = SET_ASIDE_ALIAS_INDEX.get(normalized);
  if (direct) return direct;
  const paren = value.match(/\(([A-Za-z0-9]+)\)/g);
  if (paren) {
    for (const group of paren) {
      const byAcronym = SET_ASIDE_ALIAS_INDEX.get(
        normalizeSetAsideText(group.replace(/[()]/g, ""))
      );
      if (byAcronym && !(normalized.includes("sole source") && !byAcronym.endsWith("_sole_source"))) {
        return byAcronym;
      }
    }
  }
  const withoutFar = normalized.replace(/\s+far\s+[\d ]+$/, "");
  if (withoutFar !== normalized) {
    const hit = SET_ASIDE_ALIAS_INDEX.get(withoutFar);
    if (hit) return hit;
    for (const suffix of [" program set aside", " set aside"]) {
      if (withoutFar.endsWith(suffix)) {
        const trimmed = SET_ASIDE_ALIAS_INDEX.get(withoutFar.slice(0, -suffix.length));
        if (trimmed) return trimmed;
      }
    }
  }
  for (const suffix of [" program set aside", " set aside"]) {
    if (normalized.endsWith(suffix)) {
      const trimmed = SET_ASIDE_ALIAS_INDEX.get(normalized.slice(0, -suffix.length));
      if (trimmed) return trimmed;
    }
  }
  return null;
}

/**
 * Exact disclaimer attached to every tool response in v1.
 * Required by the connector spec; do not shorten or paraphrase.
 */
export const CONNECTOR_DISCLAIMER =
  "BidReceipt is an independent private education and guidance service, not a government agency and not affiliated with SAM.gov. " +
  "The official solicitation and its amendments control; always read the official materials. " +
  "No registration approval, bid acceptance, award, or revenue is ever guaranteed.";

/** Tagline / description used in the Meta connectors listing. */
export const CONNECTOR_TAGLINE =
  "Find government contracts you can actually bid on, and learn how to bid, right inside Muse.";

export const CONNECTOR_DESCRIPTION =
  "BidReceipt helps small businesses find live US federal, state, and subcontracting opportunities matched to what they do, track deadlines, and prepare bid-ready checklists. " +
  "We are an independent private education and guidance service. We are not a government agency and are not affiliated with SAM.gov.";
