import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { ensureUser } from "@/lib/access";
import { opportunityProfiles } from "@/db/schema";
import { checkWindowRateLimit } from "@/lib/ratelimit";
import { splitList } from "@/lib/matching";
import {
  clearPendingSuggestions,
  expandProfileSuggestions,
  expansionInputHash,
  getPendingSuggestions,
  llmEnabled,
  setPendingSuggestions,
} from "@/lib/llm";

const MAX = {
  companyName: 120,
  naicsCodes: 200,
  certifications: 200,
  state: 2,
  keywords: 300,
  capacityNotes: 1000,
};

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length === 0) return null;
  return v.slice(0, max);
}

function validateNaics(value: string | null): string | null {
  if (!value) return "NAICS codes must be 6 digits each, separated by commas.";
  const codes = value.split(",").map((s) => s.trim()).filter(Boolean);
  if (codes.length === 0 || codes.length > 5) {
    return "Enter 1 to 5 NAICS codes, separated by commas.";
  }
  if (!codes.every((c) => /^\d{6}$/.test(c))) {
    return "Each NAICS code must be exactly 6 digits.";
  }
  return null;
}

export async function GET() {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  }
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(opportunityProfiles)
      .where(eq(opportunityProfiles.userId, userId));
    const pending = getPendingSuggestions(userId);
    return NextResponse.json({
      profile: rows[0] ?? null,
      pendingSuggestions: pending ? pending.suggestions : null,
    });
  } catch (err) {
    console.error("opportunity-profile GET error", err);
    return NextResponse.json({ error: "Could not load your profile." }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  }

  const rl = await checkWindowRateLimit({ key: `opportunity-profile:${userId}`, max: 10, windowMs: 60_000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a minute and try again." },
      { status: 429 }
    );
  }

  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }

    const companyName = clean(body.companyName, MAX.companyName);
    const naicsCodes = clean(body.naicsCodes, MAX.naicsCodes);
    const certifications = clean(body.certifications, MAX.certifications);
    let state = clean(body.state, MAX.state);
    const keywords = clean(body.keywords, MAX.keywords);
    const capacityNotes = clean(body.capacityNotes, MAX.capacityNotes);

    if (state) {
      state = state.toUpperCase();
      if (!/^[A-Z]{2}$/.test(state)) {
        return NextResponse.json(
          { error: "State must be a 2-letter US state code, for example TX." },
          { status: 400 }
        );
      }
    }

    const naicsError = validateNaics(naicsCodes);
    if (naicsError) {
      return NextResponse.json({ error: naicsError }, { status: 400 });
    }

    const kwList = (keywords ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (kwList.length === 0 || kwList.length > 8) {
      return NextResponse.json(
        { error: "Enter 1 to 8 keywords describing your services, separated by commas." },
        { status: 400 }
      );
    }
    if (kwList.some((k) => k.length > 40)) {
      return NextResponse.json(
        { error: "Each keyword must be 40 characters or fewer." },
        { status: 400 }
      );
    }

    const db = getDb();
    await ensureUser(userId);
    await db
      .insert(opportunityProfiles)
      .values({
        userId,
        companyName,
        naicsCodes,
        certifications,
        state,
        keywords,
        capacityNotes,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: opportunityProfiles.userId,
        set: {
          companyName,
          naicsCodes,
          certifications,
          state,
          keywords,
          capacityNotes,
          updatedAt: new Date(),
        },
      });

    // A1: at profile-save time only, expand capacity notes plus keywords
    // into suggested synonym keywords and candidate NAICS codes. This is
    // env-key-gated: without LLM_API_KEY nothing runs and the response is
    // the same save as before, with suggestions null. Suggestions are
    // returned and held as pending for the opportunities page. They are
    // never written into the profile until the user confirms (POST).
    let suggestions = null;
    if (llmEnabled() && (capacityNotes || keywords)) {
      const input = {
        capacityNotes,
        keywords: splitList(keywords),
        naicsCodes: splitList(naicsCodes),
      };
      suggestions = await expandProfileSuggestions(input);
      if (suggestions) {
        setPendingSuggestions(userId, expansionInputHash(input), suggestions);
      }
    }

    return NextResponse.json({ ok: true, suggestions });
  } catch (err) {
    console.error("opportunity-profile PUT error", err);
    return NextResponse.json({ error: "Could not save your profile." }, { status: 500 });
  }
}

/**
 * Confirm or dismiss pending expansion suggestions. Accepts the plain
 * HTML form from the opportunities page (checkboxes named keyword and
 * naics, or action=dismiss) and JSON { keywords, naicsCodes } or
 * { action: "dismiss" }. Only values from the pending suggestion set can
 * be confirmed, and profile caps still apply (8 keywords, 5 NAICS).
 * Extra selections beyond the caps are skipped and reported.
 */
export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  }

  const rl = await checkWindowRateLimit({ key: `opportunity-profile-confirm:${userId}`, max: 10, windowMs: 60_000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a minute and try again." },
      { status: 429 }
    );
  }

  // Same-origin check for the cookie-authenticated form post.
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) {
    return NextResponse.json({ error: "Invalid request." }, { status: 403 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  const isForm = contentType.includes("form");
  let action: string | null = null;
  let pickedKeywords: string[] = [];
  let pickedNaics: string[] = [];

  try {
    if (isForm) {
      const form = await req.formData();
      action = typeof form.get("action") === "string" ? String(form.get("action")) : null;
      pickedKeywords = form.getAll("keyword").map(String);
      pickedNaics = form.getAll("naics").map(String);
    } else {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) {
        return NextResponse.json({ error: "Invalid request." }, { status: 400 });
      }
      action = typeof body.action === "string" ? body.action : null;
      pickedKeywords = Array.isArray(body.keywords) ? body.keywords.map(String) : [];
      pickedNaics = Array.isArray(body.naicsCodes) ? body.naicsCodes.map(String) : [];
    }
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const backToPage = (status: string) =>
    NextResponse.redirect(
      new URL(`/dashboard/opportunities?suggestions=${status}`, req.url),
      303
    );

  if (action === "dismiss") {
    clearPendingSuggestions(userId);
    return isForm ? backToPage("dismissed") : NextResponse.json({ ok: true, dismissed: true });
  }

  const pending = getPendingSuggestions(userId);
  if (!pending) {
    return isForm
      ? backToPage("expired")
      : NextResponse.json(
          { error: "No pending suggestions. Save your profile again to get new ones." },
          { status: 404 }
        );
  }

  // Only suggested values can be confirmed through this route.
  const allowedKeywords = new Map(
    pending.suggestions.keywords.map((k) => [k.toLowerCase(), k])
  );
  const allowedNaics = new Set(pending.suggestions.naicsCodes);
  const confirmedKeywords = pickedKeywords
    .map((k) => allowedKeywords.get(k.trim().toLowerCase()))
    .filter((k): k is string => Boolean(k));
  const confirmedNaics = pickedNaics
    .map((c) => c.trim())
    .filter((c) => allowedNaics.has(c));

  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(opportunityProfiles)
      .where(eq(opportunityProfiles.userId, userId));
    const profile = rows[0];
    if (!profile) {
      return isForm
        ? backToPage("expired")
        : NextResponse.json({ error: "Save your profile first." }, { status: 404 });
    }

    const mergedKeywords = splitList(profile.keywords);
    const skipped: string[] = [];
    for (const kw of confirmedKeywords) {
      if (mergedKeywords.some((k) => k.toLowerCase() === kw.toLowerCase())) continue;
      if (mergedKeywords.length >= 8) {
        skipped.push(kw);
        continue;
      }
      mergedKeywords.push(kw);
    }
    const mergedNaics = splitList(profile.naicsCodes);
    for (const code of confirmedNaics) {
      if (mergedNaics.includes(code)) continue;
      if (mergedNaics.length >= 5) {
        skipped.push(code);
        continue;
      }
      mergedNaics.push(code);
    }

    await db
      .update(opportunityProfiles)
      .set({
        keywords: mergedKeywords.join(", "),
        naicsCodes: mergedNaics.join(", "),
        updatedAt: new Date(),
      })
      .where(eq(opportunityProfiles.userId, userId));

    clearPendingSuggestions(userId);
    if (isForm) return backToPage(skipped.length > 0 ? "partial" : "added");
    return NextResponse.json({
      ok: true,
      keywords: mergedKeywords,
      naicsCodes: mergedNaics,
      skipped,
    });
  } catch (err) {
    console.error("opportunity-profile POST error", err);
    return isForm
      ? backToPage("error")
      : NextResponse.json({ error: "Could not update your profile." }, { status: 500 });
  }
}
