/**
 * BidReceipt bid readiness check (pure function, no I/O).
 *
 * This evaluates only what the caller states. It does not query SAM.gov,
 * SBA, or any exclusion list, and it never declares that a business can
 * or cannot bid. Every check defaults to "unknown" when the input does
 * not settle it, and the verdict names say exactly what was found:
 *
 *   any check fails      -> FAIL_ON_STATED_INPUTS
 *   else any unknown     -> INSUFFICIENT_EVIDENCE
 *   else (all pass)      -> NO_FAIL_ON_CHECKED_ITEMS
 *
 * NO_FAIL_ON_CHECKED_ITEMS means only that nothing in the stated inputs
 * failed these eight checks. It is not a determination by any agency.
 *
 * This module is also the single source for verdict aggregation and for
 * the disclaimer text. The web checker (src/app/checker/page.tsx) imports
 * aggregateVerdict and the disclaimer constants from here, and the MCP
 * route should import BIDRECEIPT_DISCLAIMER from here instead of keeping
 * its own copy, so the surfaces cannot drift apart.
 */

export type CheckStatus = "pass" | "fail" | "unknown";

export type CheckId =
  | "sam_registration"
  | "uei_present"
  | "naics_match"
  | "size_standard"
  | "set_aside_certification"
  | "exclusions"
  | "past_performance"
  | "bonding_or_capacity";

export type Verdict =
  | "FAIL_ON_STATED_INPUTS"
  | "INSUFFICIENT_EVIDENCE"
  | "NO_FAIL_ON_CHECKED_ITEMS";

export interface EligibilityInput {
  /** Stated SAM.gov entity registration status. */
  samRegistrationStatus?: "active" | "inactive" | "not_registered" | "unknown";
  /** ISO date (YYYY-MM-DD) the SAM registration expires, if known. */
  samRegistrationExpiresOn?: string;
  /** 12-character Unique Entity ID, if the business has one. */
  uei?: string | null;
  /** 6-digit NAICS code on the opportunity. */
  opportunityNaics?: string;
  /** 6-digit NAICS codes the business operates under. */
  businessNaicsCodes?: string[];
  /** Size standard stated for the opportunity, if known. */
  sizeStandard?: { type: "revenue" | "employees"; limit: number };
  annualRevenueUsd?: number;
  employeeCount?: number;
  /**
   * Set-aside type on the opportunity, for example "8(a)", "HUBZone",
   * "SDVOSB", "WOSB", "small_business", or "none" / "full_and_open".
   * Common written forms such as "SBA 8(a)" and "Women-Owned Small
   * Business" are recognized through the alias table below.
   */
  setAsideType?: string;
  /**
   * Certifications the business states it holds. Omit when unknown;
   * pass an empty array to state that it holds none.
   */
  certifications?: string[];
  /** Stated exclusion status. This function does not check any list. */
  exclusionsStatus?: "none_found" | "excluded" | "unknown";
  pastPerformance?: "relevant" | "some" | "none" | "unknown";
  /** Whether the solicitation requires relevant past performance. */
  pastPerformanceRequired?: boolean;
  requiredBondingUsd?: number;
  bondingCapacityUsd?: number;
  /** Stated ability to staff and perform the work, when no bond applies. */
  capacityConfirmed?: boolean;
  /** ISO date used for expiry comparisons. Defaults to today (UTC). */
  asOfDate?: string;
}

export interface EligibilityCheck {
  id: CheckId;
  label: string;
  status: CheckStatus;
  reason: string;
  /** What would settle this check, when it is not a pass. */
  evidenceNeeded: string | null;
}

export interface EligibilityResult {
  verdict: Verdict;
  checks: EligibilityCheck[];
  counts: { pass: number; fail: number; unknown: number };
  disclaimer: string;
  freeHelpNote: string;
}

/**
 * Single disclaimer source. Every surface (web checker, MCP tools, and
 * any future caller) must render these constants verbatim instead of
 * restating the text, so legal wording cannot drift between surfaces.
 */
export const BIDRECEIPT_DISCLAIMER =
  "BidReceipt is an independent private service, not a government agency and not affiliated " +
  "with SAM.gov. SAM.gov registration is free. The official solicitation and its amendments " +
  "control; always read the official materials. Nothing here is legal advice, and no " +
  "registration approval, bid acceptance, award, or revenue is ever guaranteed.";

export const ELIGIBILITY_DISCLAIMER =
  "This check reads only the inputs you stated. It does not query SAM.gov, SBA, or any " +
  "exclusion list, it is not legal advice, and it is not a determination by any agency. " +
  "The official solicitation and its amendments control who may bid and what proof is required.";

export const FREE_HELP_NOTE =
  "Free routes first: SAM.gov entity registration is free at sam.gov, and your local APEX " +
  "Accelerator (formerly PTAC) gives free counseling on registration, certifications, and " +
  "bidding. No private service can register you faster than you can register yourself, and " +
  "you should never share your Login.gov or SAM.gov credentials with anyone.";

// ---------------------------------------------------------------------------
// Verdict aggregation (shared by checkEligibility and the web checker)
// ---------------------------------------------------------------------------

/** A stated answer. "na" is only honored where the check allows it. */
export type CheckAnswer = CheckStatus | "na";

export interface VerdictEntry {
  id: string;
  status: CheckAnswer;
  /**
   * True only when "not applicable" is a real possibility for this check
   * (for example a set-aside certification when there is no set-aside, or
   * bonding when none is required). An "na" answer on any other check is
   * treated as "unknown": SAM registration, UEI, and exclusions always
   * apply to a federal bid, so they can never be waived by answering na.
   */
  naApplicable?: boolean;
}

export interface VerdictAggregation {
  verdict: Verdict;
  counts: { pass: number; fail: number; unknown: number; na: number };
  /** Entries with na normalized: honored na stays na, other na is unknown. */
  normalized: { id: string; status: CheckAnswer }[];
}

/**
 * The one verdict aggregator. Rules, in order:
 *   any fail                         -> FAIL_ON_STATED_INPUTS
 *   else any unknown                 -> INSUFFICIENT_EVIDENCE
 *   else no pass at all (all na, or
 *     no entries)                    -> INSUFFICIENT_EVIDENCE
 *   else                             -> NO_FAIL_ON_CHECKED_ITEMS
 * An all-na result is insufficient evidence, never a pass: nothing was
 * actually checked.
 */
export function aggregateVerdict(entries: readonly VerdictEntry[]): VerdictAggregation {
  const normalized = entries.map((entry) => ({
    id: entry.id,
    status: (entry.status === "na" && !entry.naApplicable
      ? "unknown"
      : entry.status) as CheckAnswer,
  }));
  const counts = {
    pass: normalized.filter((e) => e.status === "pass").length,
    fail: normalized.filter((e) => e.status === "fail").length,
    unknown: normalized.filter((e) => e.status === "unknown").length,
    na: normalized.filter((e) => e.status === "na").length,
  };
  const verdict: Verdict =
    counts.fail > 0
      ? "FAIL_ON_STATED_INPUTS"
      : counts.unknown > 0 || counts.pass === 0
        ? "INSUFFICIENT_EVIDENCE"
        : "NO_FAIL_ON_CHECKED_ITEMS";
  return { verdict, counts, normalized };
}

// ---------------------------------------------------------------------------
// Calendar date validation
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True only for a real calendar date in YYYY-MM-DD form. A regex alone
 * accepts 2026-02-31; the round-trip through Date.UTC rejects dates that
 * do not exist, including February 29 in non-leap years.
 */
export function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const UEI_RE = /^[A-Za-z0-9]{12}$/;
const NAICS_RE = /^\d{6}$/;

function check(
  id: CheckId,
  label: string,
  status: CheckStatus,
  reason: string,
  evidenceNeeded: string | null = null
): EligibilityCheck {
  return { id, label, status, reason, evidenceNeeded: status === "pass" ? null : evidenceNeeded };
}

function normalizeCert(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Canonical key for a set-aside type or a stated certification, so the
 * written forms people actually use match: "SBA 8(a)" and "8(a) Business
 * Development" both mean 8a, "Women-Owned Small Business" means wosb,
 * "Service-Disabled Veteran-Owned Small Business" means sdvosb. Order
 * matters: the longer, more specific phrases are tested first so that
 * EDWOSB is not read as WOSB and SDVOSB is not read as VOSB. Anything
 * unrecognized keeps its normalized form and simply will not match.
 */
export function canonicalCertKey(value: string): string {
  const key = normalizeCert(value);
  if (
    key === "edwosb" ||
    key.includes("economicallydisadvantagedwomenowned")
  ) {
    return "edwosb";
  }
  if (key === "wosb" || key.includes("womenowned")) return "wosb";
  if (
    key === "sdvosb" ||
    key.includes("servicedisabledveteranowned") ||
    key.includes("servicedisabledveteran")
  ) {
    return "sdvosb";
  }
  if (key === "vosb" || key.includes("veteranowned")) return "vosb";
  if (key === "hubzone" || key.includes("historicallyunderutilizedbusinesszone")) {
    return "hubzone";
  }
  if (
    key === "8a" ||
    key === "sba8a" ||
    key.includes("8aprogram") ||
    key.includes("8acertified") ||
    key.includes("8abusinessdevelopment")
  ) {
    return "8a";
  }
  if (key === "none" || key === "fullandopen" || key === "unrestricted") return key;
  if (key === "sb" || key === "total" || key.includes("smallbusiness")) {
    return "smallbusiness";
  }
  return key;
}

/** Canonical keys for set-aside types and the certifications that match. */
const SET_ASIDE_KEYS: Record<string, string[]> = {
  "8a": ["8a"],
  hubzone: ["hubzone"],
  sdvosb: ["sdvosb"],
  vosb: ["vosb", "sdvosb"],
  wosb: ["wosb", "edwosb"],
  edwosb: ["edwosb"],
};

function samCheck(input: EligibilityInput, today: string | null): EligibilityCheck {
  const id = "sam_registration" as const;
  const label = "SAM.gov entity registration";
  const evidence = "Active SAM.gov entity registration status and its expiration date, from sam.gov.";
  switch (input.samRegistrationStatus) {
    case "not_registered":
      return check(id, label, "fail",
        "Stated as not registered in SAM.gov. An active entity registration is required to bid as a prime contractor.",
        "Register free at sam.gov, then recheck.");
    case "inactive":
      return check(id, label, "fail",
        "Stated SAM.gov registration is inactive. It must be active at offer and award.",
        "Renew the registration free at sam.gov, then recheck.");
    case "active": {
      const exp = input.samRegistrationExpiresOn;
      if (exp !== undefined && !isValidIsoCalendarDate(exp)) {
        return check(id, label, "unknown",
          "Registration stated active, but the expiration date given is not a real calendar date in YYYY-MM-DD form.",
          evidence);
      }
      if (exp !== undefined && today === null) {
        return check(id, label, "unknown",
          "Registration stated active, but the as-of date given is not a real calendar date, so the expiration date cannot be compared.",
          evidence);
      }
      if (exp !== undefined && today !== null && exp < today) {
        return check(id, label, "fail",
          `Registration stated active but the expiration date ${exp} is before ${today}.`,
          "Renew the registration free at sam.gov, then recheck.");
      }
      return check(id, label, "pass",
        exp
          ? `Registration stated active through ${exp}. Keep it active through offer and award.`
          : "Registration stated active. No expiration date was given, so confirm it stays active through offer and award.");
    }
    default:
      return check(id, label, "unknown",
        "SAM.gov registration status was not stated.", evidence);
  }
}

function ueiCheck(input: EligibilityInput): EligibilityCheck {
  const id = "uei_present" as const;
  const label = "Unique Entity ID (UEI)";
  const evidence = "The 12-character UEI from the SAM.gov entity record.";
  if (input.uei === undefined || input.uei === null || input.uei.trim() === "") {
    return check(id, label, "unknown", "No UEI was stated.", evidence);
  }
  if (!UEI_RE.test(input.uei.trim())) {
    return check(id, label, "fail",
      "The UEI stated is not 12 alphanumeric characters, so it cannot be a valid UEI as written.",
      evidence);
  }
  return check(id, label, "pass", "A UEI in valid format was stated. Format only; ownership was not verified.");
}

function naicsCheck(input: EligibilityInput): EligibilityCheck {
  const id = "naics_match" as const;
  const label = "NAICS match";
  const evidence = "The 6-digit NAICS code on the solicitation and the NAICS codes on the SAM.gov entity record.";
  const opp = input.opportunityNaics?.trim();
  const codes = input.businessNaicsCodes?.map((c) => c.trim());
  if (!opp || !NAICS_RE.test(opp)) {
    return check(id, label, "unknown",
      opp ? "The opportunity NAICS stated is not a 6-digit code." : "No opportunity NAICS code was stated.",
      evidence);
  }
  if (!codes || codes.length === 0) {
    return check(id, label, "unknown", "No business NAICS codes were stated.", evidence);
  }
  if (codes.includes(opp)) {
    return check(id, label, "pass", `Opportunity NAICS ${opp} is among the business NAICS codes stated.`);
  }
  // Unknown, not fail: a NAICS mismatch does not by itself bar a bid. The
  // solicitation NAICS drives the size standard, so this needs evidence,
  // but it is not a stated-input disqualifier.
  return check(id, label, "unknown",
    `Opportunity NAICS ${opp} is not among the business NAICS codes stated (${codes.join(", ")}). ` +
    "A mismatch does not always bar a bid, but the solicitation NAICS drives the size standard, so confirm before bidding.",
    evidence);
}

function sizeCheck(input: EligibilityInput): EligibilityCheck {
  const id = "size_standard" as const;
  const label = "Size standard";
  const evidence =
    "The size standard for the solicitation NAICS (from SBA) and the business average annual receipts or employee count, as the standard specifies.";
  const std = input.sizeStandard;
  if (!std || typeof std.limit !== "number" || !(std.limit > 0)) {
    return check(id, label, "unknown", "No size standard was stated for this opportunity.", evidence);
  }
  const metric = std.type === "revenue" ? input.annualRevenueUsd : input.employeeCount;
  const metricName = std.type === "revenue" ? "annual revenue" : "employee count";
  if (metric === undefined || typeof metric !== "number" || Number.isNaN(metric) || metric < 0) {
    return check(id, label, "unknown",
      `A ${metricName} size standard was stated, but no ${metricName} figure was given.`, evidence);
  }
  if (metric <= std.limit) {
    return check(id, label, "pass",
      `Stated ${metricName} (${metric.toLocaleString("en-US")}) is at or under the stated limit (${std.limit.toLocaleString("en-US")}). ` +
      "Affiliation rules can change the count; SBA rules control.");
  }
  return check(id, label, "fail",
    `Stated ${metricName} (${metric.toLocaleString("en-US")}) is over the stated limit (${std.limit.toLocaleString("en-US")}).`,
    evidence);
}

function setAsideCheck(input: EligibilityInput, size: EligibilityCheck): EligibilityCheck {
  const id = "set_aside_certification" as const;
  const label = "Set-aside certification";
  const evidence =
    "The set-aside type on the solicitation and current certification records (SBA or VA, as applicable).";
  const raw = input.setAsideType?.trim();
  if (!raw) {
    return check(id, label, "unknown", "No set-aside type was stated for this opportunity.", evidence);
  }
  const key = canonicalCertKey(raw);
  if (key === "none" || key === "fullandopen" || key === "unrestricted") {
    return check(id, label, "pass", "Opportunity stated as full and open, so no set-aside certification is required.");
  }
  if (key === "smallbusiness") {
    if (size.status === "pass") {
      return check(id, label, "pass", "Small business set-aside, and the size standard check passed on stated inputs.");
    }
    if (size.status === "fail") {
      return check(id, label, "fail", "Small business set-aside, and the size standard check failed on stated inputs.", evidence);
    }
    return check(id, label, "unknown", "Small business set-aside, but size against the standard is not settled.", evidence);
  }
  const accepted = SET_ASIDE_KEYS[key];
  if (!accepted) {
    return check(id, label, "unknown",
      `Set-aside type "${raw}" is not one this check recognizes, so no call is made.`, evidence);
  }
  if (input.certifications === undefined) {
    return check(id, label, "unknown",
      `Opportunity is set aside (${raw}), but certifications held were not stated.`, evidence);
  }
  const held = input.certifications.map(canonicalCertKey);
  if (held.some((c) => accepted.includes(c))) {
    return check(id, label, "pass",
      `A matching certification was stated for the ${raw} set-aside. Currency was not verified.`);
  }
  return check(id, label, "fail",
    `Opportunity is set aside (${raw}) and no matching certification was stated. ` +
    "Certifications stated: " + (input.certifications.length ? input.certifications.join(", ") : "none") + ".",
    evidence);
}

function exclusionsCheck(input: EligibilityInput): EligibilityCheck {
  const id = "exclusions" as const;
  const label = "Exclusions";
  const evidence = "A current SAM.gov exclusions search for the entity and its principals.";
  switch (input.exclusionsStatus) {
    case "excluded":
      return check(id, label, "fail",
        "Stated as excluded. An excluded entity cannot receive federal awards.", evidence);
    case "none_found":
      return check(id, label, "pass",
        "Stated that no exclusion was found. This check did not search any list; recheck on SAM.gov before bidding.");
    default:
      return check(id, label, "unknown",
        "Exclusion status was not stated, and this check does not search SAM.gov.", evidence);
  }
}

function pastPerformanceCheck(input: EligibilityInput): EligibilityCheck {
  const id = "past_performance" as const;
  const label = "Past performance";
  const evidence =
    "The solicitation past performance requirements and records of similar work (size, scope, complexity).";
  switch (input.pastPerformance) {
    case "relevant":
      return check(id, label, "pass", "Relevant past performance was stated.");
    case "some":
      return check(id, label, "unknown",
        "Some past performance was stated, but relevance to this requirement is not settled.", evidence);
    case "none":
      if (input.pastPerformanceRequired === true) {
        // Unknown, not fail: teaming or a subcontractor record may still
        // count, and neutral treatment rules vary. The solicitation
        // controls, so this needs evidence rather than a hard fail.
        return check(id, label, "unknown",
          "No past performance was stated and the solicitation is stated to require it. " +
          "Teaming or a subcontractor record may still count; the solicitation controls.", evidence);
      }
      if (input.pastPerformanceRequired === false) {
        return check(id, label, "pass",
          "No past performance stated, and none is stated to be required. Neutral treatment may apply; the solicitation controls.");
      }
      return check(id, label, "unknown",
        "No past performance was stated, and whether the solicitation requires it was not stated.", evidence);
    default:
      return check(id, label, "unknown", "Past performance was not stated.", evidence);
  }
}

function bondingCheck(input: EligibilityInput): EligibilityCheck {
  const id = "bonding_or_capacity" as const;
  const label = "Bonding or capacity";
  const evidence =
    "Bond requirements in the solicitation and a surety letter stating single and aggregate limits, or a staffing and delivery plan.";
  const required = input.requiredBondingUsd;
  if (required !== undefined && typeof required === "number" && required > 0) {
    const capacity = input.bondingCapacityUsd;
    if (capacity === undefined || typeof capacity !== "number" || Number.isNaN(capacity)) {
      return check(id, label, "unknown",
        `Bonding of $${required.toLocaleString("en-US")} is stated as required, but no bonding capacity was given.`,
        evidence);
    }
    if (capacity >= required) {
      return check(id, label, "pass",
        `Stated bonding capacity ($${capacity.toLocaleString("en-US")}) covers the stated requirement ($${required.toLocaleString("en-US")}).`);
    }
    return check(id, label, "fail",
      `Stated bonding capacity ($${capacity.toLocaleString("en-US")}) is under the stated requirement ($${required.toLocaleString("en-US")}).`,
      evidence);
  }
  if (input.capacityConfirmed === true) {
    return check(id, label, "pass", "Capacity to staff and perform was stated as confirmed, and no bond requirement was stated.");
  }
  if (input.capacityConfirmed === false) {
    // Unknown, not fail: unconfirmed capacity can still be closed with a
    // staffing plan or a teaming partner before the due date.
    return check(id, label, "unknown",
      "Capacity to perform was stated as not confirmed. A staffing and delivery plan, or a teaming partner, may still close this before the due date.",
      evidence);
  }
  return check(id, label, "unknown",
    "No bond requirement and no capacity statement were given.", evidence);
}

export function checkEligibility(input: EligibilityInput = {}): EligibilityResult {
  // An invalid as-of date is not silently replaced with today: expiry
  // comparison becomes unknown instead (see samCheck).
  const today =
    input.asOfDate === undefined
      ? new Date().toISOString().slice(0, 10)
      : isValidIsoCalendarDate(input.asOfDate)
        ? input.asOfDate
        : null;

  const size = sizeCheck(input);
  const checks: EligibilityCheck[] = [
    samCheck(input, today),
    ueiCheck(input),
    naicsCheck(input),
    size,
    setAsideCheck(input, size),
    exclusionsCheck(input),
    pastPerformanceCheck(input),
    bondingCheck(input),
  ];

  const aggregation = aggregateVerdict(
    checks.map((c) => ({ id: c.id, status: c.status }))
  );

  return {
    verdict: aggregation.verdict,
    checks,
    counts: {
      pass: aggregation.counts.pass,
      fail: aggregation.counts.fail,
      unknown: aggregation.counts.unknown,
    },
    disclaimer: ELIGIBILITY_DISCLAIMER,
    freeHelpNote: FREE_HELP_NOTE,
  };
}
