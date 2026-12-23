/**
 * BidReceipt MCP endpoint (Streamable HTTP, MCP 2025-06-18).
 *
 * POST only. Responds to every request with a single JSON body
 * (Content-Type: application/json); no Server-Sent Events. Batches are
 * capped at 5 requests. The request body is read as a stream with a byte
 * cap enforced before parsing, so chunked requests without a
 * Content-Length header are capped too (determinism audit D4).
 *
 * Tools (read-only, no auth):
 *   - search_opportunities      live or seed opportunity search
 *   - get_opportunity_details   one opportunity in full
 *   - get_contractor            award ledger lookup by UEI or name
 *   - expiring_contracts        ledger contracts by end date
 *   - check_eligibility         stated-inputs bid readiness check
 *   - get_guidance              free SAM.gov and bidding guidance
 *
 * Input validation is derived from the TOOLS input schemas below, which
 * are the single source for allowed keys, required keys, enums, string
 * lengths, numeric ranges, and array sizes. Per-tool code adds only the
 * semantic checks a schema cannot express (NAICS and UEI formats, real
 * calendar dates, exactly one of uei or query).
 *
 * Abuse controls: daily per-caller cap (MCP_ANON_DAILY_CAP, default 25)
 * plus a global daily cap (MCP_GLOBAL_DAILY_CAP, default 500), enforced
 * in Neon Postgres when DATABASE_URL is set and best-effort in memory
 * otherwise. See src/lib/ratelimit.ts. Every tool result carries a
 * disclaimer and rate-limit metadata; ledger results also carry the
 * bounded-sample limitation. Location exposure is city and state only:
 * no points of contact and no ZIP codes in any tool result.
 */
import { NextResponse } from "next/server";
import { checkMcpRateLimit, type RateLimitResult } from "@/lib/ratelimit";
import {
  searchOpportunities,
  getOpportunityDetail,
  normalizeStateCode,
} from "@/lib/connector/opportunities";
import { getGuidance, listGuidanceTopics } from "@/lib/connector/guidance";
import type { OpportunityFilters } from "@/lib/connector/types";
import {
  expiringContracts,
  getContractor,
  sampleMetadata,
  searchContractors,
  LEDGER_LIMITATION,
} from "@/lib/ledger";
import {
  BIDRECEIPT_DISCLAIMER,
  checkEligibility,
  isValidIsoCalendarDate,
  type EligibilityInput,
} from "@/lib/eligibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL = "2025-06-18";
const SERVER_VERSION = "2.0.0";
const MAX_BATCH = 5;
const MAX_BODY_BYTES = 65536;
const MAX_STR = 200;

// ---------------------------------------------------------------------------
// JSON-RPC helpers
// ---------------------------------------------------------------------------

type RpcId = string | number | null;

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function rpcError(id: RpcId, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

function rpcResult(id: RpcId, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function toolResult(id: RpcId, payload: Record<string, unknown>) {
  return rpcResult(id, {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  });
}

function rateLimitMeta(rl: RateLimitResult) {
  return {
    remaining_today: rl.remaining,
    per_caller_daily_cap: rl.perCallerCap,
    global_daily_cap: rl.globalCap,
    backend: rl.backend,
    ...(rl.degraded ? { degraded: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Tool definitions. The inputSchema of each tool is the single source for
// validation: allowed keys, required keys, enums, and limits are all read
// from here by validateAgainstSchema.
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: "search_opportunities",
    description:
      "Search US federal opportunities matched to a small business. Filter by keywords, NAICS codes, " +
      "set-aside type, place-of-performance state, agency, and deadlines. Keywords use AND semantics: " +
      "every keyword must match as a whole word (a small synonym table applies, for example custodial " +
      "also matches janitorial) in the title, summary, description, agency, or category; live SAM.gov " +
      "records carry no summary or description text, so live keyword matching reads the title and " +
      "agency. Set-aside " +
      "values resolve through a canonical map, so SDVOSB and Service-Disabled Veteran-Owned Small " +
      "Business mean the same competitive set-aside; sole-source variants are separate. Every result " +
      "includes the official solicitation link and city and state only, never a ZIP or contact. The " +
      "data_source field says whether results are live (samgov) or sample seed listings; degraded true " +
      "means live SAM.gov failed and seed answered. Live search covers notices posted within the last " +
      "year, and a bounded_scan field appears when the bounded live scan did not cover every upstream " +
      "record, so more matches may exist. Stale items (past deadline) are excluded unless " +
      "include_expired is set.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        keywords: { type: "string", description: "Free-text keywords, e.g. 'IT services', 'custodial'. Every keyword must match as a whole word.", maxLength: MAX_STR },
        naics: {
          anyOf: [
            { type: "string", maxLength: 6 },
            { type: "array", items: { type: "string", maxLength: 6 }, maxItems: 10 },
          ],
          description: "6-digit NAICS code(s)",
        },
        set_aside: { type: "string", description: 'e.g. "8(a)", "HUBZone", "SDVOSB", "WOSB", "Small Business"', maxLength: 60 },
        state: { type: "string", description: "2-letter place-of-performance state code, e.g. TX", maxLength: 2 },
        agency: { type: "string", description: "Agency name substring, e.g. 'Veterans Affairs'", maxLength: MAX_STR },
        posted_within_days: { type: "integer", minimum: 1, maximum: 365, description: "Only items posted within this many days" },
        due_within_days: { type: "integer", minimum: 1, maximum: 365, description: "Only items due within this many days" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max results (default 10)" },
        include_expired: { type: "boolean", description: "Include items whose response deadline has passed (default false)" },
      },
    },
  },
  {
    name: "get_opportunity_details",
    description:
      "Detail for one opportunity: title, agency, office, notice type, deadlines, NAICS, set-aside, " +
      "place of performance (city and state only), and the official solicitation link. Live SAM.gov " +
      "records do not include summary, description text, requirements, submission method, contacts, " +
      "or amendments; those fields are null and named in unavailable_fields, and the official " +
      "solicitation at detail_url controls. Seed sample records may carry a summary or description. " +
      "Contacts are never exposed from any source. degraded true means live SAM.gov failed or missed " +
      "and a seed sample record answered.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        notice_id: { type: "string", description: "The notice_id from a search_opportunities result", maxLength: MAX_STR },
      },
      required: ["notice_id"],
    },
  },
  {
    name: "get_contractor",
    description:
      "Look up a federal contractor in the BidReceipt award ledger (bounded USAspending sample). " +
      "Pass uei for one contractor with its awards in the sample, or query to search contractor " +
      "names. City and state only, taken from the contractor's latest award in the sample. Absence " +
      "from this bounded sample proves nothing about a business.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        uei: { type: "string", description: "12-character Unique Entity ID", maxLength: 12 },
        query: { type: "string", description: "Contractor name substring to search", maxLength: 100 },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max name-search matches (default 20)" },
      },
    },
  },
  {
    name: "expiring_contracts",
    description:
      "Contracts in the BidReceipt award ledger sorted by end date, soonest first. Filter by " +
      "6-digit NAICS and/or the calendar year the contract ends. Without a year, only contracts " +
      "ending today or later are returned. End dates are as reported; extensions and recompetes " +
      "are not guaranteed.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        naics: { type: "string", description: "6-digit NAICS code", maxLength: 6 },
        year: { type: "integer", minimum: 2000, maximum: 2100, description: "Calendar year the contract ends" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Max results (default 25)" },
      },
    },
  },
  {
    name: "check_eligibility",
    description:
      "Bid readiness check over stated inputs only. Runs eight checks (SAM registration, UEI, " +
      "NAICS match, size standard, set-aside certification, exclusions, past performance, " +
      "bonding or capacity), each pass, fail, or unknown. Unknown is the default when an input " +
      "is missing. The verdict is FAIL_ON_STATED_INPUTS, INSUFFICIENT_EVIDENCE, or " +
      "NO_FAIL_ON_CHECKED_ITEMS. It never declares that a business can bid, and it queries no " +
      "government system.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        sam_registration_status: { type: "string", enum: ["active", "inactive", "not_registered", "unknown"] },
        sam_registration_expires_on: { type: "string", description: "YYYY-MM-DD", maxLength: 10 },
        uei: { type: "string", description: "12-character Unique Entity ID", maxLength: 12 },
        opportunity_naics: { type: "string", description: "6-digit NAICS code on the opportunity", maxLength: 6 },
        business_naics_codes: { type: "array", items: { type: "string", maxLength: 6 }, maxItems: 20 },
        size_standard: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: { type: "string", enum: ["revenue", "employees"] },
            limit: { type: "number", exclusiveMinimum: 0 },
          },
          required: ["type", "limit"],
        },
        annual_revenue_usd: { type: "number", minimum: 0 },
        employee_count: { type: "number", minimum: 0 },
        set_aside_type: { type: "string", description: 'e.g. "8(a)", "HUBZone", "SDVOSB", "WOSB", "small_business", "none"', maxLength: 60 },
        certifications: { type: "array", items: { type: "string", maxLength: 60 }, maxItems: 20, description: "Certifications held; empty array states none" },
        exclusions_status: { type: "string", enum: ["none_found", "excluded", "unknown"] },
        past_performance: { type: "string", enum: ["relevant", "some", "none", "unknown"] },
        past_performance_required: { type: "boolean" },
        required_bonding_usd: { type: "number", minimum: 0 },
        bonding_capacity_usd: { type: "number", minimum: 0 },
        capacity_confirmed: { type: "boolean" },
        as_of_date: { type: "string", description: "YYYY-MM-DD", maxLength: 10 },
      },
    },
  },
  {
    name: "get_guidance",
    description:
      "Free SAM.gov registration walkthrough and bidding guidance: registration steps, NAICS selection, common rejection reasons, the zero-to-first-bid roadmap, and set-aside basics. Educational content with official links; not legal advice.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        topic: {
          type: "string",
          enum: listGuidanceTopics(),
          description: "Guidance topic",
        },
      },
      required: ["topic"],
    },
  },
] as const;

const TOOL_NAMES = TOOLS.map((t) => t.name) as readonly string[];

// ---------------------------------------------------------------------------
// Schema-derived input validation. Bad input throws InvalidParams, which
// becomes JSON-RPC -32602. The validator interprets the JSON Schema subset
// the TOOLS schemas use: object properties with additionalProperties and
// required, string maxLength and enum, integer and number ranges, boolean,
// array maxItems and items, and anyOf. Optional null or empty-string
// values are treated as absent; strings are trimmed.
// ---------------------------------------------------------------------------

class InvalidParams extends Error {}

interface SchemaNode {
  type?: string;
  properties?: Record<string, SchemaNode>;
  required?: readonly string[];
  additionalProperties?: boolean;
  enum?: readonly string[];
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  maxItems?: number;
  items?: SchemaNode;
  anyOf?: readonly SchemaNode[];
  description?: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const ABSENT = Symbol("absent");

function validateAgainstSchema(
  schema: SchemaNode,
  value: unknown,
  label: string,
  required: boolean
): unknown {
  if (value === undefined || value === null) {
    if (required) throw new InvalidParams(`${label} is required`);
    return ABSENT;
  }
  if (schema.anyOf) {
    for (const branch of schema.anyOf) {
      try {
        return validateAgainstSchema(branch, value, label, required);
      } catch (err) {
        if (!(err instanceof InvalidParams)) throw err;
      }
    }
    throw new InvalidParams(`${label} does not match any allowed form`);
  }
  switch (schema.type) {
    case "object": {
      if (!isPlainObject(value)) throw new InvalidParams(`${label} must be an object`);
      const properties = schema.properties ?? {};
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!(key in properties)) {
            throw new InvalidParams(
              `unknown argument "${key}"; allowed: ${Object.keys(properties).join(", ")}`
            );
          }
        }
      }
      const out: Record<string, unknown> = {};
      for (const [key, propSchema] of Object.entries(properties)) {
        const isRequired = (schema.required ?? []).includes(key);
        const validated = validateAgainstSchema(propSchema, value[key], key, isRequired);
        if (validated !== ABSENT) out[key] = validated;
      }
      return out;
    }
    case "string": {
      if (typeof value !== "string") throw new InvalidParams(`${label} must be a string`);
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        throw new InvalidParams(`${label} must be at most ${schema.maxLength} characters`);
      }
      const trimmed = value.trim();
      if (trimmed === "") {
        if (required) throw new InvalidParams(`${label} is required`);
        return ABSENT;
      }
      if (schema.enum && !schema.enum.includes(trimmed)) {
        throw new InvalidParams(`${label} must be one of: ${schema.enum.join(", ")}`);
      }
      return trimmed;
    }
    case "integer":
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new InvalidParams(`${label} must be a number`);
      }
      if (schema.type === "integer" && !Number.isInteger(value)) {
        throw new InvalidParams(`${label} must be an integer`);
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        throw new InvalidParams(`${label} must be at least ${schema.minimum}`);
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        throw new InvalidParams(`${label} must be at most ${schema.maximum}`);
      }
      if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
        throw new InvalidParams(`${label} must be greater than ${schema.exclusiveMinimum}`);
      }
      return value;
    }
    case "boolean": {
      if (typeof value !== "boolean") throw new InvalidParams(`${label} must be a boolean`);
      return value;
    }
    case "array": {
      if (!Array.isArray(value)) throw new InvalidParams(`${label} must be an array`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        throw new InvalidParams(`${label} must contain at most ${schema.maxItems} entries`);
      }
      if (!schema.items) return value;
      return value.map((item, index) => {
        const validated = validateAgainstSchema(schema.items!, item, label, true);
        if (validated === ABSENT) {
          throw new InvalidParams(`${label} entry ${index + 1} must not be empty`);
        }
        return validated;
      });
    }
    default:
      return value;
  }
}

/** Validate raw tool arguments against the named tool's TOOLS schema. */
function validateToolArgs(name: string, rawArgs: Record<string, unknown>): Record<string, unknown> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) {
    throw new InvalidParams(`unknown tool; available: ${TOOL_NAMES.join(", ")}`);
  }
  return validateAgainstSchema(
    tool.inputSchema as SchemaNode,
    rawArgs,
    "arguments",
    true
  ) as Record<string, unknown>;
}

// Thin accessors over validated arguments. Limits and enums were already
// enforced from the schema; these only narrow the TypeScript types.
function argString(args: Record<string, unknown>, key: string): string | undefined {
  return typeof args[key] === "string" ? (args[key] as string) : undefined;
}
function argInt(args: Record<string, unknown>, key: string): number | undefined {
  return typeof args[key] === "number" ? (args[key] as number) : undefined;
}
function argBool(args: Record<string, unknown>, key: string): boolean | undefined {
  return typeof args[key] === "boolean" ? (args[key] as boolean) : undefined;
}
function argStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  return Array.isArray(args[key]) ? (args[key] as string[]) : undefined;
}

// Semantic checks a JSON Schema cannot express.
function parseNaicsList(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.map((item) => {
    if (typeof item !== "string" || !/^\d{6}$/.test(item)) {
      throw new InvalidParams("naics must be 6-digit code(s)");
    }
    return item;
  });
}

function parseSingleNaics(args: Record<string, unknown>, key: string): string | undefined {
  const v = argString(args, key);
  if (v === undefined) return undefined;
  if (!/^\d{6}$/.test(v)) throw new InvalidParams(`${key} must be a 6-digit NAICS code`);
  return v;
}

function parseIsoDate(args: Record<string, unknown>, key: string): string | undefined {
  const v = argString(args, key);
  if (v === undefined) return undefined;
  if (!isValidIsoCalendarDate(v)) {
    throw new InvalidParams(`${key} must be a real YYYY-MM-DD calendar date`);
  }
  return v;
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

async function callTool(
  name: string,
  rawArgs: Record<string, unknown>,
  id: RpcId,
  rl: RateLimitResult
) {
  const args = validateToolArgs(name, rawArgs);
  const base = { disclaimer: BIDRECEIPT_DISCLAIMER, rate_limit: rateLimitMeta(rl) };

  if (name === "search_opportunities") {
    const stateRaw = argString(args, "state");
    const state = stateRaw === undefined ? undefined : normalizeStateCode(stateRaw) ?? undefined;
    if (stateRaw !== undefined && state === undefined) {
      throw new InvalidParams("state must be a valid 2-letter US state code");
    }
    const filters: OpportunityFilters = {
      keywords: argString(args, "keywords"),
      naics: parseNaicsList(args.naics),
      set_aside: argString(args, "set_aside"),
      state,
      agency: argString(args, "agency"),
      posted_within_days: argInt(args, "posted_within_days"),
      due_within_days: argInt(args, "due_within_days"),
      limit: argInt(args, "limit") ?? 10,
      include_expired: argBool(args, "include_expired") ?? false,
    };
    const outcome = await searchOpportunities(filters);
    return toolResult(id, {
      ...base,
      data_source: outcome.source,
      ...(outcome.degraded ? { degraded: true } : {}),
      ...(outcome.bounded_scan ? { bounded_scan: outcome.bounded_scan } : {}),
      ...(outcome.source === "seed"
        ? {
            data_note: outcome.degraded
              ? "Live SAM.gov search failed, so these are sample seed listings, not live solicitations. Verify at the official link before acting."
              : "Sample seed listings, not live solicitations. Verify at the official link before acting.",
          }
        : {}),
      count: outcome.results.length,
      opportunities: outcome.results,
    });
  }

  if (name === "get_opportunity_details") {
    const noticeId = argString(args, "notice_id") as string;
    const outcome = await getOpportunityDetail(noticeId);
    if (!outcome.detail) {
      return rpcError(id, -32001, "No opportunity found with that notice_id", {
        disclaimer: BIDRECEIPT_DISCLAIMER,
        data_source: outcome.source,
        ...(outcome.degraded ? { degraded: true } : {}),
      });
    }
    return toolResult(id, {
      ...base,
      data_source: outcome.source,
      ...(outcome.degraded ? { degraded: true } : {}),
      ...(outcome.source === "seed"
        ? {
            data_note: outcome.degraded
              ? "Live SAM.gov lookup failed or missed, so this is a sample seed listing, not a live solicitation. Verify at the official link before acting."
              : "Sample seed listing, not a live solicitation. Verify at the official link before acting.",
          }
        : {}),
      opportunity: outcome.detail,
    });
  }

  if (name === "get_contractor") {
    const uei = argString(args, "uei");
    const query = argString(args, "query");
    const limit = argInt(args, "limit") ?? 20;
    if ((uei === undefined) === (query === undefined)) {
      throw new InvalidParams("pass exactly one of uei or query");
    }
    const sample = sampleMetadata();
    const ledgerBase = {
      ...base,
      limitation: LEDGER_LIMITATION,
      sample: {
        source: sample.source,
        as_of: sample.asOf,
        award_count: sample.awardCount,
        floor_amount_usd: sample.floorAmountUsd,
        ceiling_amount_usd: sample.ceilingAmountUsd,
      },
    };
    if (uei !== undefined) {
      if (!/^[A-Za-z0-9]{12}$/.test(uei)) {
        throw new InvalidParams("uei must be 12 alphanumeric characters");
      }
      const contractor = getContractor(uei);
      return toolResult(id, {
        ...ledgerBase,
        found: contractor !== null,
        contractor,
        ...(contractor === null
          ? { note: "Not present in this bounded sample. That proves nothing about the business or its awards." }
          : {}),
      });
    }
    const matches = searchContractors(query as string, limit);
    return toolResult(id, { ...ledgerBase, count: matches.length, matches });
  }

  if (name === "expiring_contracts") {
    const naics = parseSingleNaics(args, "naics");
    const year = argInt(args, "year");
    const limit = argInt(args, "limit") ?? 25;
    const { totalMatching, contracts } = expiringContracts({ naics, year, limit });
    const sample = sampleMetadata();
    return toolResult(id, {
      ...base,
      limitation: LEDGER_LIMITATION,
      sample: {
        source: sample.source,
        as_of: sample.asOf,
        award_count: sample.awardCount,
        floor_amount_usd: sample.floorAmountUsd,
        ceiling_amount_usd: sample.ceilingAmountUsd,
        naics_codes_in_sample: sample.naicsCodes,
      },
      filters: { naics: naics ?? null, year: year ?? null },
      total_matching: totalMatching,
      count: contracts.length,
      contracts,
    });
  }

  if (name === "check_eligibility") {
    const sizeStandardRaw = isPlainObject(args.size_standard) ? args.size_standard : undefined;
    const input: EligibilityInput = {
      samRegistrationStatus: argString(args, "sam_registration_status") as
        | EligibilityInput["samRegistrationStatus"]
        | undefined,
      samRegistrationExpiresOn: parseIsoDate(args, "sam_registration_expires_on"),
      uei: argString(args, "uei") ?? null,
      opportunityNaics: parseSingleNaics(args, "opportunity_naics"),
      businessNaicsCodes: argStringArray(args, "business_naics_codes"),
      sizeStandard: sizeStandardRaw
        ? {
            type: sizeStandardRaw.type as "revenue" | "employees",
            limit: sizeStandardRaw.limit as number,
          }
        : undefined,
      annualRevenueUsd: argInt(args, "annual_revenue_usd"),
      employeeCount: argInt(args, "employee_count"),
      setAsideType: argString(args, "set_aside_type"),
      certifications: argStringArray(args, "certifications"),
      exclusionsStatus: argString(args, "exclusions_status") as
        | EligibilityInput["exclusionsStatus"]
        | undefined,
      pastPerformance: argString(args, "past_performance") as
        | EligibilityInput["pastPerformance"]
        | undefined,
      pastPerformanceRequired: argBool(args, "past_performance_required"),
      requiredBondingUsd: argInt(args, "required_bonding_usd"),
      bondingCapacityUsd: argInt(args, "bonding_capacity_usd"),
      capacityConfirmed: argBool(args, "capacity_confirmed"),
      asOfDate: parseIsoDate(args, "as_of_date"),
    };
    const result = checkEligibility(input);
    return toolResult(id, {
      ...base,
      disclaimer: result.disclaimer + " " + BIDRECEIPT_DISCLAIMER,
      verdict: result.verdict,
      counts: result.counts,
      checks: result.checks,
      free_help_note: result.freeHelpNote,
    });
  }

  if (name === "get_guidance") {
    const topic = argString(args, "topic") as string;
    const g = getGuidance(topic);
    if (!g) {
      throw new InvalidParams(
        `unknown topic; valid topics: ${listGuidanceTopics().join(", ")}`
      );
    }
    return toolResult(id, {
      ...base,
      topic: g.topic,
      title: g.title,
      body: g.body,
      official_links: g.official_links,
    });
  }

  throw new InvalidParams(`unknown tool; available: ${TOOL_NAMES.join(", ")}`);
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

async function handleOne(
  req: RpcRequest,
  httpReq: Request
): Promise<{ status: number; body: unknown } | null> {
  const rawId = req.id;
  const id: RpcId =
    typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
  const isNotification = rawId === undefined || rawId === null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    if (isNotification) return null;
    return { status: 400, body: rpcError(id, -32600, "Invalid JSON-RPC 2.0 request") };
  }
  const method = req.method;

  if (method.startsWith("notifications/")) return null;

  switch (method) {
    case "initialize": {
      const params = isPlainObject(req.params) ? req.params : {};
      const clientProto = params.protocolVersion;
      const negotiated =
        typeof clientProto === "string" && SUPPORTED_PROTOCOLS.includes(clientProto)
          ? clientProto
          : DEFAULT_PROTOCOL;
      return {
        status: 200,
        body: rpcResult(id, {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: { name: "bidreceipt-mcp", title: "BidReceipt", version: SERVER_VERSION },
          instructions:
            "BidReceipt helps small businesses find federal opportunities, look up contractors " +
            "and expiring contracts in a bounded USAspending award sample, run a stated-inputs " +
            "bid readiness check, and learn SAM.gov registration and bidding basics. " +
            BIDRECEIPT_DISCLAIMER,
        }),
      };
    }
    case "ping":
      return { status: 200, body: rpcResult(id, {}) };
    case "tools/list":
      return { status: 200, body: rpcResult(id, { tools: TOOLS }) };
    case "tools/call": {
      const params = isPlainObject(req.params) ? req.params : {};
      const toolName = typeof params.name === "string" ? params.name : "";
      const argsRaw = params.arguments ?? {};
      if (!isPlainObject(argsRaw)) {
        return {
          status: 200,
          body: rpcError(id, -32602, "Invalid params: arguments must be an object"),
        };
      }

      const rl = await checkMcpRateLimit(httpReq);
      if (!rl.allowed) {
        console.warn(
          `[mcp-rate-limit] scope=${rl.scope} tool=${toolName.slice(0, 60)} backend=${rl.backend}`
        );
        return {
          status: 200,
          body: rpcError(
            id,
            -32000,
            rl.scope === "global"
              ? "BidReceipt daily anonymous usage cap reached for all callers. Try again tomorrow (UTC)."
              : `Anonymous usage cap reached (${rl.perCallerCap} tool calls/day). Try again tomorrow (UTC).`,
            {
              disclaimer: BIDRECEIPT_DISCLAIMER,
              scope: rl.scope,
              remaining_today: 0,
              backend: rl.backend,
              retry: "tomorrow UTC",
            }
          ),
        };
      }

      try {
        const out = await callTool(toolName, argsRaw, id, rl);
        return { status: 200, body: out };
      } catch (err) {
        if (err instanceof InvalidParams) {
          return {
            status: 200,
            body: rpcError(id, -32602, `Invalid params: ${err.message}`, {
              disclaimer: BIDRECEIPT_DISCLAIMER,
            }),
          };
        }
        console.error(
          "[mcp] tool call failed:",
          err instanceof Error ? err.message : "unknown error"
        );
        return {
          status: 200,
          body: rpcError(id, -32603, "Internal error", {
            disclaimer: BIDRECEIPT_DISCLAIMER,
          }),
        };
      }
    }
    default:
      if (isNotification) return null;
      return { status: 200, body: rpcError(id, -32601, `Method not found: ${method.slice(0, 100)}`) };
  }
}

class BodyTooLarge extends Error {}

/**
 * Read the request body as text with a hard byte cap enforced while
 * reading, before any JSON parsing. Chunked requests carry no
 * Content-Length, so the cap is counted from the stream itself and the
 * stream is cancelled as soon as the cap is exceeded.
 */
async function readBodyWithCap(req: Request): Promise<string> {
  const contentLength = parseInt(req.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new BodyTooLarge();
  }
  if (!req.body) {
    const text = await req.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      throw new BodyTooLarge();
    }
    return text;
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function POST(req: Request) {
  let text: string;
  try {
    text = await readBodyWithCap(req);
  } catch (err) {
    if (err instanceof BodyTooLarge) {
      return json(rpcError(null, -32600, "Request body too large"), 413);
    }
    return json(rpcError(null, -32700, "Parse error: request body could not be read"), 400);
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, "Parse error: request body is not valid JSON"), 400);
  }

  if (Array.isArray(body)) {
    if (body.length === 0) {
      return json(rpcError(null, -32600, "Invalid request: empty batch"), 400);
    }
    if (body.length > MAX_BATCH) {
      return json(
        rpcError(null, -32600, `Invalid request: batch size exceeds ${MAX_BATCH}`),
        400
      );
    }
  } else if (!isPlainObject(body)) {
    return json(rpcError(null, -32600, "Invalid JSON-RPC 2.0 request"), 400);
  }

  const requests = (Array.isArray(body) ? body : [body]) as RpcRequest[];
  const responses: unknown[] = [];
  for (const r of requests) {
    const out = await handleOne(isPlainObject(r) ? r : {}, req);
    if (out === null) continue;
    responses.push(out.body);
  }
  if (responses.length === 0) {
    return new NextResponse(null, { status: 202 });
  }
  return json(Array.isArray(body) ? responses : responses[0]);
}

function methodNotAllowed() {
  return json(
    rpcError(null, -32600, "Method not allowed: this endpoint accepts POST only"),
    405
  );
}

export async function GET() {
  return methodNotAllowed();
}
export async function DELETE() {
  return methodNotAllowed();
}
export async function PUT() {
  return methodNotAllowed();
}
export async function PATCH() {
  return methodNotAllowed();
}
