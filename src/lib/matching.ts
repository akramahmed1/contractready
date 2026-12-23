/**
 * Opportunity matching: builds a tailored SAM.gov search pack from the
 * customer's business profile. URL patterns were verified against live
 * SAM.gov search result URLs (index=opp, active status filter, keyword
 * tags, serviceClassificationWrapper NAICS filter, setAside filter,
 * placeOfPerformance state filter). We link out to SAM.gov rather than
 * scraping it: the customer runs the search in their own browser and can
 * save it to their own SAM.gov account for email alerts.
 *
 * Certifications and state from the profile are used as search filters
 * only, exactly as the user entered them. Nothing here verifies that the
 * user holds a certification or is eligible for a set-aside.
 */

export interface OpportunityProfile {
  companyName: string | null;
  naicsCodes: string | null;
  certifications: string | null;
  state: string | null;
  keywords: string | null;
  capacityNotes: string | null;
}

export interface SearchPackLink {
  label: string;
  url: string;
  hint: string;
  /** Per-link button label, so each card says where it goes. */
  cta: string;
}

interface SamSearchOptions {
  keyword?: string;
  naicsCodes?: string[];
  setAsides?: Array<{ key: string; value: string }>;
  state?: string;
}

const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  PR: "Puerto Rico", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia",
  WI: "Wisconsin", WY: "Wyoming",
};

function samSearchUrl(opts: SamSearchOptions): string {
  const params = new URLSearchParams();
  params.set("index", "opp");
  params.set("page", "1");
  params.set("pageSize", "25");
  params.set("sort", "-modifiedDate");
  params.set("sfm[status][is_active]", "true");
  if (opts.keyword) {
    params.set("sfm[simpleSearch][keywordRadio]", "ALL");
    params.set("sfm[simpleSearch][keywordTags][0][key]", opts.keyword);
    params.set("sfm[simpleSearch][keywordTags][0][value]", opts.keyword);
  }
  (opts.naicsCodes ?? []).forEach((code, i) => {
    params.set(`sfm[serviceClassificationWrapper][naics][${i}][key]`, code);
    params.set(`sfm[serviceClassificationWrapper][naics][${i}][value]`, code);
  });
  (opts.setAsides ?? []).forEach((sa, i) => {
    params.set(`sfm[setAside][${i}][key]`, sa.key);
    params.set(`sfm[setAside][${i}][value]`, sa.value);
  });
  if (opts.state) {
    params.set("sfm[placeOfPerformance][state][0][key]", opts.state);
    const name = STATE_NAMES[opts.state];
    params.set(
      "sfm[placeOfPerformance][state][0][value]",
      name ? `${opts.state} - ${name}` : opts.state
    );
  }
  return `https://sam.gov/search/?${params.toString()}`;
}

/** Split a comma list, trimming and deduping case-insensitively. */
export function splitList(value: string | null): string[] {
  if (!value) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of value.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Map certification text the user entered to SAM.gov set-aside filter
 * codes. Closed vocabulary, matched deterministically. Unrecognized text
 * produces no filter rather than a guessed one.
 */
export function setAsidesForCertifications(
  certifications: string | null
): Array<{ key: string; value: string; label: string }> {
  if (!certifications) return [];
  const text = certifications.toLowerCase();
  if (/\bnone\b/.test(text) && text.replace(/\bnone\b/g, "").trim().length === 0) {
    return [];
  }
  const found: Array<{ key: string; value: string; label: string }> = [];
  const add = (key: string, value: string, label: string) => {
    if (!found.some((f) => f.key === key)) found.push({ key, value, label });
  };
  // EDWOSB before WOSB: the longer name contains the shorter one.
  if (/edwosb|economically disadvantaged/.test(text)) {
    add(
      "EDWOSB",
      "SBA Certified Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)",
      "EDWOSB"
    );
  } else if (/wosb|women[- ]owned/.test(text)) {
    add(
      "WOSB",
      "SBA Certified Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)",
      "WOSB"
    );
  }
  if (/sdvosb|service[- ]disabled veteran/.test(text)) {
    add(
      "SDVOSBC",
      "Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)",
      "SDVOSB"
    );
  }
  if (/hubzone/.test(text)) {
    add(
      "HZC",
      "Historically Underutilized Business (HUBZone) Set-Aside (FAR 19.13)",
      "HUBZone"
    );
  }
  if (/8\s*\(a\)|\b8a\b/.test(text)) {
    add("8A", "8(a) Set-Aside (FAR 19.8)", "8(a)");
  }
  if (/small business/.test(text) && !/women|veteran/.test(text)) {
    add("SBA", "Total Small Business Set-Aside (FAR 19.5)", "small business");
  }
  return found;
}

/** Tailored search links built from the customer's profile. */
export function buildSearchPack(profile: OpportunityProfile): SearchPackLink[] {
  const links: SearchPackLink[] = [];
  const keywords = splitList(profile.keywords).slice(0, 8);
  const naics = splitList(profile.naicsCodes)
    .filter((c) => /^\d{6}$/.test(c))
    .slice(0, 5);
  const setAsides = setAsidesForCertifications(profile.certifications);
  const state =
    profile.state && /^[A-Za-z]{2}$/.test(profile.state.trim())
      ? profile.state.trim().toUpperCase()
      : null;

  for (const kw of keywords) {
    links.push({
      label: `Contract opportunities matching "${kw}"`,
      url: samSearchUrl({ keyword: kw }),
      hint: "Active solicitations on SAM.gov, newest first. Sign in to SAM.gov to save this search and get daily email alerts.",
      cta: `Open "${kw}" search on SAM.gov`,
    });
  }

  for (const code of naics) {
    links.push({
      label: `Contract opportunities under NAICS ${code}`,
      url: samSearchUrl({ naicsCodes: [code] }),
      hint: "Active solicitations filtered to this NAICS code on SAM.gov, newest first. Check the size standard for the code before you bid.",
      cta: `Open NAICS ${code} search on SAM.gov`,
    });
  }

  if (setAsides.length > 0) {
    const labels = setAsides.map((s) => s.label).join(", ");
    links.push({
      label: `Set-aside opportunities for your listed certifications (${labels})`,
      url: samSearchUrl({ naicsCodes: naics, setAsides }),
      hint: "Filtered to your NAICS codes and the set-aside types matching the certifications you listed in your profile. We do not verify certifications. Only bid set-asides you currently hold and qualify for.",
      cta: "Open set-aside search on SAM.gov",
    });
  }

  if (state) {
    links.push({
      label: `Opportunities with place of performance in ${state}`,
      url: samSearchUrl({ naicsCodes: naics, state }),
      hint: "Filtered to your NAICS codes and work performed in your state. Many solicitations are performed elsewhere or remotely, so keep the unfiltered searches too.",
      cta: `Open ${state} search on SAM.gov`,
    });
  }

  links.push({
    label: "Subcontracting opportunities on SBA Connect (SubNet)",
    url: "https://connect.sba.gov/Home/Login",
    hint: "Prime contractors post subcontracting and teaming opportunities on SBA Connect (SubNet). A free account is required. Filter by your NAICS code and state once you are in.",
    cta: "Open SBA Connect (SubNet)",
  });

  return links;
}

/** Plain-language summary of the profile used for admin guidance. */
export function profileSummary(profile: OpportunityProfile): string {
  const parts: string[] = [];
  if (profile.companyName) parts.push(profile.companyName);
  const naics = splitList(profile.naicsCodes);
  if (naics.length > 0) parts.push(`NAICS: ${naics.join(", ")}`);
  if (profile.certifications) parts.push(`Certifications: ${profile.certifications}`);
  if (profile.state) parts.push(`State: ${profile.state.toUpperCase()}`);
  const keywords = splitList(profile.keywords);
  if (keywords.length > 0) parts.push(`Keywords: ${keywords.join(", ")}`);
  return parts.join(" | ") || "Profile not completed yet.";
}
