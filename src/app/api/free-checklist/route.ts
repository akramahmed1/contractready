import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { leads } from "@/db/schema";
import { LEAD_CONSENT_VERSION } from "@/lib/consent";
import { checkIpRateLimit } from "@/lib/ratelimit";
import { logEvent } from "@/lib/analytics";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req: Request) {
  try {
    // Abuse protection: 5 submissions per hour per IP.
    const rl = await checkIpRateLimit(req, { scope: "free-checklist", max: 5, windowMs: 3_600_000 });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }

    const body = (await req.json().catch(() => null)) as {
      email?: unknown;
      // Honeypot: real users never fill this hidden field.
      company_website?: unknown;
    } | null;

    if (typeof body?.company_website === "string" && body.company_website.trim() !== "") {
      // Pretend success so bots cannot tell they were caught.
      return NextResponse.json({ ok: true });
    }

    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

    if (!email || !EMAIL_RE.test(email) || email.length > 254) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }

    const db = getDb();
    const inserted = await db
      .insert(leads)
      .values({ email, source: "free-checklist", consentVersion: LEAD_CONSENT_VERSION })
      .onConflictDoNothing()
      .returning({ id: leads.id });

    logEvent("checklist_signup", "/api/free-checklist", null);
    if (inserted.length > 0) {
      const { sendEmail, checklistDeliveryEmail } = await import("@/lib/email");
      await sendEmail({ to: email, type: "checklist_delivery", template: checklistDeliveryEmail() });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    // Never leak raw errors to the client.
    console.error("free-checklist error", err);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
