import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { getUserTier } from "@/lib/access";
import { tierUnlocks } from "@/lib/tiers";
import { getTemplate } from "@/content/templates";
import { opportunityProfiles } from "@/db/schema";
import { checkWindowRateLimit } from "@/lib/ratelimit";
import { draftTemplateFill, llmEnabled } from "@/lib/llm";

/**
 * User-initiated template draft fill (audit A2). The deterministic
 * skeleton and tier gating stay; this only drafts from the saved
 * opportunity profile plus details the user types here. The result is
 * labeled DRAFT and never certifies eligibility or past performance.
 *
 * Env-key-gated: without LLM_API_KEY this returns 503 with a blank
 * template fallback and makes no external call, so no spend is possible.
 */
export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }

  // Spend guard: at most 5 draft generations per user per minute.
  if (!(await checkWindowRateLimit({ key: `template-draft:${userId}`, max: 5, windowMs: 60_000 })).allowed) {
    return NextResponse.json(
      { error: "Too many draft requests. Please wait a minute and try again." },
      { status: 429 }
    );
  }

  let body: { templateId?: unknown; inputs?: unknown };
  try {
    body = (await req.json()) as { templateId?: unknown; inputs?: unknown };
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  const template =
    typeof body.templateId === "string" ? getTemplate(body.templateId) : undefined;
  if (!template) {
    return NextResponse.json({ error: "Unknown template." }, { status: 404 });
  }

  const tier = await getUserTier(userId);
  if (!tierUnlocks(tier, template.tier)) {
    return NextResponse.json(
      { error: "Upgrade to use this template." },
      { status: 403 }
    );
  }

  const inputs =
    typeof body.inputs === "string" ? body.inputs.trim().slice(0, 4000) : "";

  if (!llmEnabled()) {
    return NextResponse.json(
      {
        error:
          "Draft fill is not available right now. The blank template still works.",
        fallback: "blank",
      },
      { status: 503 }
    );
  }

  let profile = null;
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(opportunityProfiles)
      .where(eq(opportunityProfiles.userId, userId));
    profile = rows[0] ?? null;
  } catch {
    profile = null;
  }

  const draft = await draftTemplateFill({
    templateTitle: template.title,
    skeleton: template.markdown,
    fillGuidance: template.fillGuidance,
    profile: profile
      ? {
          companyName: profile.companyName,
          naicsCodes: profile.naicsCodes,
          certifications: profile.certifications,
          state: profile.state,
          keywords: profile.keywords,
          capacityNotes: profile.capacityNotes,
        }
      : null,
    inputs,
  });

  if (!draft) {
    return NextResponse.json(
      {
        error:
          "Could not generate a draft just now. The blank template still works.",
        fallback: "blank",
      },
      { status: 503 }
    );
  }

  return NextResponse.json({ ok: true, label: "DRAFT", draft });
}
