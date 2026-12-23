/**
 * Provider-agnostic LLM client (Stage 2, audit A1/A2).
 *
 * Hard rules:
 * - Env-key-gated. Without LLM_API_KEY every function returns null before
 *   any network call, so no spend is possible and callers fall back to the
 *   deterministic behavior that existed before this module.
 * - OpenAI-compatible chat completions over plain fetch. No dependency.
 *   LLM_BASE_URL defaults to https://api.openai.com/v1 and LLM_MODEL
 *   defaults to gpt-4o-mini; set both to use any compatible provider.
 * - Never throws. Disabled, timeout, HTTP error, and malformed responses
 *   all return null. Callers must treat null as "use the fallback".
 * - Model output is never trusted directly. Expansion suggestions pass
 *   deterministic validation here, and template drafts get a fixed DRAFT
 *   banner added here, not by the model.
 */

import { createHash } from "node:crypto";

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

type Env = Record<string, string | undefined>;

export function llmConfig(env: Env = process.env): LlmConfig | null {
  const apiKey = (env.LLM_API_KEY ?? "").trim();
  if (!apiKey) return null;
  const baseUrl = (env.LLM_BASE_URL ?? "").trim().replace(/\/+$/, "") ||
    "https://api.openai.com/v1";
  const model = (env.LLM_MODEL ?? "").trim() || "gpt-4o-mini";
  return { apiKey, baseUrl, model };
}

export function llmEnabled(env: Env = process.env): boolean {
  return llmConfig(env) !== null;
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface LlmCallOptions {
  env?: Env;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * One chat completion. Returns the assistant text, or null when disabled
 * or on any failure. The fetch is only reached when a key is configured.
 */
export async function chatComplete(
  messages: ChatMessage[],
  opts: LlmCallOptions = {}
): Promise<string | null> {
  const config = llmConfig(opts.env ?? process.env);
  if (!config) return null;

  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );
  try {
    const res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 800,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) return null;
    return content;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse a JSON object from model text, tolerating code fences. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// A1: profile expansion suggestions (write-time only, user confirms)
// ---------------------------------------------------------------------------

export interface ExpansionSuggestions {
  keywords: string[];
  naicsCodes: string[];
}

export const MAX_SUGGESTED_KEYWORDS = 8;
export const MAX_SUGGESTED_NAICS = 5;

/**
 * Deterministic validation of raw model output. Keywords: strings of 2 to
 * 40 chars, no commas or newlines, deduped case-insensitively against the
 * profile and each other, at most 8. NAICS: exactly 6 digits, deduped
 * against the profile and each other, at most 5.
 */
export function validateExpansion(
  raw: unknown,
  existing: { keywords: string[]; naicsCodes: string[] }
): ExpansionSuggestions {
  const empty: ExpansionSuggestions = { keywords: [], naicsCodes: [] };
  if (!raw || typeof raw !== "object") return empty;
  const obj = raw as Record<string, unknown>;

  const seenKeywords = new Set(existing.keywords.map((k) => k.trim().toLowerCase()));
  const keywords: string[] = [];
  if (Array.isArray(obj.keywords)) {
    for (const item of obj.keywords) {
      if (keywords.length >= MAX_SUGGESTED_KEYWORDS) break;
      if (typeof item !== "string") continue;
      const kw = item.trim().replace(/\s+/g, " ");
      if (kw.length < 2 || kw.length > 40) continue;
      if (/[,\n\r]/.test(kw)) continue;
      const key = kw.toLowerCase();
      if (seenKeywords.has(key)) continue;
      seenKeywords.add(key);
      keywords.push(kw);
    }
  }

  const seenNaics = new Set(existing.naicsCodes.map((c) => c.trim()));
  const naicsCodes: string[] = [];
  if (Array.isArray(obj.naicsCodes)) {
    for (const item of obj.naicsCodes) {
      if (naicsCodes.length >= MAX_SUGGESTED_NAICS) break;
      const code = typeof item === "number" ? String(item) : item;
      if (typeof code !== "string") continue;
      const trimmed = code.trim();
      if (!/^\d{6}$/.test(trimmed)) continue;
      if (seenNaics.has(trimmed)) continue;
      seenNaics.add(trimmed);
      naicsCodes.push(trimmed);
    }
  }

  return { keywords, naicsCodes };
}

export interface ExpansionInput {
  capacityNotes: string | null;
  keywords: string[];
  naicsCodes: string[];
}

/** Stable cache key for one expansion input. */
export function expansionInputHash(input: ExpansionInput): string {
  const normalized = JSON.stringify({
    capacityNotes: (input.capacityNotes ?? "").trim().toLowerCase(),
    keywords: input.keywords.map((k) => k.trim().toLowerCase()).sort(),
    naicsCodes: [...input.naicsCodes].sort(),
  });
  return createHash("sha256").update(normalized).digest("hex");
}

// In-memory caches. The opportunity_profiles table has no column for
// suggestions (schema is commerce-owned in this stage), so suggestions
// live in process memory keyed by input hash, plus a per-user pending
// slot the opportunities page renders for confirmation. A restart or a
// second instance loses them; the profile itself is never touched until
// the user confirms. Persisting needs a migration (see stage report).
const expansionCache = new Map<string, ExpansionSuggestions>();
const EXPANSION_CACHE_MAX = 500;

export function getCachedExpansion(hash: string): ExpansionSuggestions | null {
  return expansionCache.get(hash) ?? null;
}

export function setCachedExpansion(hash: string, value: ExpansionSuggestions): void {
  if (expansionCache.size >= EXPANSION_CACHE_MAX) {
    const oldest = expansionCache.keys().next().value;
    if (oldest !== undefined) expansionCache.delete(oldest);
  }
  expansionCache.set(hash, value);
}

export interface PendingSuggestions {
  hash: string;
  suggestions: ExpansionSuggestions;
  createdAt: number;
}

const pendingByUser = new Map<string, PendingSuggestions>();
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export function setPendingSuggestions(
  userId: string,
  hash: string,
  suggestions: ExpansionSuggestions
): void {
  if (suggestions.keywords.length === 0 && suggestions.naicsCodes.length === 0) {
    pendingByUser.delete(userId);
    return;
  }
  pendingByUser.set(userId, { hash, suggestions, createdAt: Date.now() });
}

export function getPendingSuggestions(userId: string): PendingSuggestions | null {
  const pending = pendingByUser.get(userId);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > PENDING_TTL_MS) {
    pendingByUser.delete(userId);
    return null;
  }
  return pending;
}

export function clearPendingSuggestions(userId: string): void {
  pendingByUser.delete(userId);
}

/**
 * Ask the model to expand capacity notes plus keywords into synonym
 * keyword sets and candidate NAICS codes. Returns validated suggestions,
 * or null when disabled or on any failure. Cached by input hash so a
 * repeat save with identical input costs nothing.
 */
export async function expandProfileSuggestions(
  input: ExpansionInput,
  opts: LlmCallOptions = {}
): Promise<ExpansionSuggestions | null> {
  if (!llmEnabled(opts.env ?? process.env)) return null;

  const hash = expansionInputHash(input);
  const cached = getCachedExpansion(hash);
  if (cached) return cached;

  const text = await chatComplete(
    [
      {
        role: "system",
        content:
          "You help a small business find federal contract opportunities. " +
          "Reply with a single JSON object and nothing else, in the form " +
          '{"keywords": ["..."], "naicsCodes": ["123456"]}. ' +
          "Keywords are short search phrases (synonyms and related terms a " +
          "solicitation might use), at most 8, each at most 40 characters, " +
          "no commas inside a keyword. NAICS codes are candidate 6-digit " +
          "codes that fit the described work, at most 5. Do not repeat " +
          "keywords or codes the business already listed. Only suggest " +
          "terms grounded in the description given.",
      },
      {
        role: "user",
        content:
          `Capacity notes: ${input.capacityNotes ?? "(none)"}\n` +
          `Current keywords: ${input.keywords.join(", ") || "(none)"}\n` +
          `Current NAICS codes: ${input.naicsCodes.join(", ") || "(none)"}`,
      },
    ],
    { ...opts, maxTokens: 400 }
  );
  if (!text) return null;
  const parsed = parseJsonObject(text);
  if (!parsed) return null;
  const suggestions = validateExpansion(parsed, {
    keywords: input.keywords,
    naicsCodes: input.naicsCodes,
  });
  setCachedExpansion(hash, suggestions);
  return suggestions;
}

// ---------------------------------------------------------------------------
// A2: template draft fill (user-initiated, skeleton stays deterministic)
// ---------------------------------------------------------------------------

export interface DraftFillInput {
  templateTitle: string;
  skeleton: string;
  fillGuidance?: string;
  profile: {
    companyName: string | null;
    naicsCodes: string | null;
    certifications: string | null;
    state: string | null;
    keywords: string | null;
    capacityNotes: string | null;
  } | null;
  /** Extra facts the user typed for this draft. Source material only. */
  inputs: string;
}

export const DRAFT_BANNER =
  "DRAFT - generated from your profile and the details you provided. " +
  "Review every line before use. Nothing here certifies eligibility, " +
  "certifications, or past performance. Delete anything you cannot " +
  "verify, and fill remaining blanks yourself.";

const MAX_DRAFT_CHARS = 20_000;

/** Deterministic cleanup of model draft text. */
export function cleanDraftText(text: string): string | null {
  const cleaned = text
    .replace(/[\u2013\u2014]/g, "-")
    .trim();
  if (cleaned.length === 0 || cleaned.length > MAX_DRAFT_CHARS) return null;
  return cleaned;
}

/**
 * Draft-fill a template skeleton from profile plus user inputs. Source
 * fields only: the model is told to leave blanks where facts are missing
 * and never to invent certifications, eligibility, or past performance.
 * Returns the draft with the fixed DRAFT banner prepended, or null when
 * disabled or on any failure (caller serves the blank template).
 */
export async function draftTemplateFill(
  input: DraftFillInput,
  opts: LlmCallOptions = {}
): Promise<string | null> {
  if (!llmEnabled(opts.env ?? process.env)) return null;

  const p = input.profile;
  const profileText = p
    ? [
        `Company name: ${p.companyName ?? "(not provided)"}`,
        `NAICS codes: ${p.naicsCodes ?? "(not provided)"}`,
        `Certifications listed by the user: ${p.certifications ?? "(not provided)"}`,
        `State: ${p.state ?? "(not provided)"}`,
        `Service keywords: ${p.keywords ?? "(not provided)"}`,
        `Capacity notes: ${p.capacityNotes ?? "(not provided)"}`,
      ].join("\n")
    : "(no profile saved)";

  const text = await chatComplete(
    [
      {
        role: "system",
        content:
          "You fill in a business template skeleton using only the source " +
          "facts provided. Rules: use only facts from the profile and the " +
          "user details. Where a fact is missing, leave the blank line " +
          "from the skeleton unchanged. Never invent or certify " +
          "eligibility, certifications, registrations, contract history, " +
          "past performance, metrics, or contact details. Certifications " +
          "may only be restated exactly as the user listed them. Keep the " +
          "skeleton structure and headings. Output only the filled " +
          "template in markdown, with no preamble." +
          (input.fillGuidance ? ` Template guidance: ${input.fillGuidance}` : ""),
      },
      {
        role: "user",
        content:
          `Template: ${input.templateTitle}\n\n` +
          `Skeleton:\n${input.skeleton}\n\n` +
          `Profile (source facts):\n${profileText}\n\n` +
          `Details provided by the user for this draft:\n${input.inputs || "(none)"}`,
      },
    ],
    { ...opts, maxTokens: 2000, timeoutMs: opts.timeoutMs ?? 30_000 }
  );
  if (!text) return null;
  const cleaned = cleanDraftText(text);
  if (!cleaned) return null;
  return `${DRAFT_BANNER}\n\n${cleaned}\n`;
}
