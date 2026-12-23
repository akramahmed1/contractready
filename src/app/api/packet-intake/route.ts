import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { packetRequests, productOrders, users } from "@/db/schema";
import { PRODUCTS } from "@/lib/tiers";
import { isReferenceId, newReferenceId } from "@/lib/stripe";

/**
 * Evidence packet intake. Public form, so validation is strict: length
 * caps, email format, a honeypot field, and a simple in-memory per-IP
 * rate limit keyed on the trusted end of the forwarded chain. The
 * in-memory limit resets on restart and does not span instances; it is
 * a speed bump for bots, not a security boundary.
 *
 * Fail closed: intake creates the packet order row and the intake row
 * together, linked by reference id, so payment can bind to this exact
 * solicitation. If the database is missing or the write fails, the
 * response is 503 with a retry message. Nothing is logged with contact
 * email, UEI, company, or solicitation, and no reference id is handed
 * out for a request that exists nowhere queryable.
 *
 * No SAM.gov or Login.gov credentials are ever requested or stored.
 */

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 5;
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [key, times] of hits) {
      if (times.every((t) => now - t >= WINDOW_MS)) hits.delete(key);
    }
  }
  return recent.length > MAX_PER_WINDOW;
}

/** Returns the trimmed string, or null when present but over the cap.
 * Over-length input is rejected, never silently truncated. */
function clean(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > max ? null : trimmed;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UEI_RE = /^[A-Za-z0-9]{12}$/;
const NAICS_RE = /^\d{6}$/;

function unavailable() {
  return NextResponse.json(
    {
      error:
        "Intake is temporarily unavailable and nothing was saved. Please wait a few minutes and send the form again.",
    },
    { status: 503 }
  );
}

export async function POST(req: Request) {
  // Rightmost forwarded entry is the hop closest to this server; the
  // leftmost is client-forgeable and must not key the limit.
  const forwarded = req.headers.get("x-forwarded-for");
  const ip =
    req.headers.get("x-real-ip") ||
    forwarded?.split(",").map((part) => part.trim()).filter(Boolean).pop() ||
    "unknown";
  if (rateLimited(ip)) {
    return NextResponse.json(
      { error: "Too many intake requests from this connection. Please wait and try again." },
      { status: 429 }
    );
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return NextResponse.json({ error: "Please complete the form and try again." }, { status: 400 });
  }

  // Honeypot: real users never see or fill this field. Pretend success
  // with a reference in the real format; store nothing.
  if (typeof body.website === "string" && body.website.trim()) {
    return NextResponse.json({ ok: true, referenceId: newReferenceId(), stored: true });
  }

  const companyName = clean(body.companyName, 160);
  const ueiRaw = clean(body.uei, 12);
  const solicitation = clean(body.solicitation, 500);
  const naics = clean(body.naics, 6);
  const setAsideType = clean(body.setAsideType, 80);
  const contactEmail = clean(body.contactEmail, 254);
  const notes = clean(body.notes, 2000);
  const referenceIdInput = body.referenceId ?? null;

  if (
    companyName === null ||
    ueiRaw === null ||
    solicitation === null ||
    naics === null ||
    setAsideType === null ||
    contactEmail === null ||
    notes === null
  ) {
    return NextResponse.json(
      { error: "One or more fields are too long. Shorten them and try again." },
      { status: 400 }
    );
  }
  if (
    referenceIdInput !== null &&
    referenceIdInput !== "" &&
    !isReferenceId(referenceIdInput)
  ) {
    return NextResponse.json(
      { error: "That reference id is not in the expected format." },
      { status: 400 }
    );
  }

  const uei = ueiRaw.toUpperCase();
  const errors: string[] = [];
  if (!companyName) errors.push("Company name is required.");
  if (!solicitation) errors.push("Solicitation number or official URL is required.");
  if (!contactEmail || !EMAIL_RE.test(contactEmail)) errors.push("A valid contact email is required.");
  if (uei && !UEI_RE.test(uei)) errors.push("UEI must be 12 letters or numbers, or left blank.");
  if (naics && !NAICS_RE.test(naics)) errors.push("NAICS must be 6 digits, or left blank.");
  if (errors.length > 0) {
    return NextResponse.json({ error: errors.join(" ") }, { status: 400 });
  }

  let userId: string | null = null;
  try {
    userId = (await auth()).userId;
  } catch {
    userId = null;
  }

  if (!process.env.DATABASE_URL) {
    console.error("packet-intake: database not configured, intake refused");
    return unavailable();
  }

  let createdOrderId: number | null = null;
  try {
    const db = getDb();
    if (userId) {
      await db.insert(users).values({ id: userId }).onConflictDoNothing();
    }

    // Intake after payment: attach to the order the buyer already
    // paid for, named by reference id. Intake before payment: create
    // the order row now so checkout can bind to it later.
    let order: typeof productOrders.$inferSelect | null = null;
    if (isReferenceId(referenceIdInput)) {
      const rows = await db
        .select()
        .from(productOrders)
        .where(eq(productOrders.referenceId, referenceIdInput))
        .limit(1);
      order = rows[0] ?? null;
      if (!order || order.product !== "packet") {
        return NextResponse.json(
          { error: "That reference id does not match a packet order. Check it and try again." },
          { status: 404 }
        );
      }
      if (order.userId && userId && order.userId !== userId) {
        return NextResponse.json(
          { error: "That reference id belongs to a different account." },
          { status: 403 }
        );
      }
      if (order.packetRequestId) {
        return NextResponse.json(
          {
            error:
              "Intake is already recorded for that reference id. Quote the reference id in follow-up mail instead of sending a second form.",
          },
          { status: 409 }
        );
      }
      if (order.status === "refunded" || order.status === "canceled") {
        return NextResponse.json(
          { error: "That order is closed. Send a new intake without a reference id to start again." },
          { status: 409 }
        );
      }
    } else {
      const inserted = await db
        .insert(productOrders)
        .values({
          referenceId: newReferenceId(),
          userId,
          product: "packet",
          status: "requested",
          expectedAmountCents: PRODUCTS.packet.priceCents,
          currency: PRODUCTS.packet.currency,
        })
        .returning();
      order = inserted[0] ?? null;
      if (!order) return unavailable();
      createdOrderId = order.id;
    }

    const ownerId = order.userId ?? userId;
    const intakeStatus =
      order.status === "paid" || order.status === "in_progress"
        ? "paid"
        : order.status === "delivered"
          ? "delivered"
          : "requested";
    const intakeRows = await db
      .insert(packetRequests)
      .values({
        referenceId: order.referenceId,
        orderId: order.id,
        userId: ownerId,
        companyName,
        uei: uei || null,
        solicitation,
        naics: naics || null,
        setAsideType: setAsideType || null,
        contactEmail,
        notes: notes || null,
        status: intakeStatus,
      })
      .returning({ id: packetRequests.id });
    const intakeId = intakeRows[0]?.id;
    if (!intakeId) return unavailable();

    await db
      .update(productOrders)
      .set({
        packetRequestId: intakeId,
        userId: ownerId,
        updatedAt: new Date(),
      })
      .where(eq(productOrders.id, order.id));

    return NextResponse.json({
      ok: true,
      referenceId: order.referenceId,
      stored: true,
      orderStatus: order.status,
      message:
        order.status === "paid"
          ? "Intake received and matched to your paid order. Keep your reference id for follow-up."
          : "Intake received. Keep your reference id for follow-up and for checkout, so payment matches this solicitation.",
    });
  } catch (err) {
    // Roll back a just-created order so a retry starts clean and no
    // orphan order waits for a payment that will never bind to it.
    if (createdOrderId !== null) {
      try {
        await getDb()
          .delete(productOrders)
          .where(
            and(
              eq(productOrders.id, createdOrderId),
              eq(productOrders.status, "requested"),
              isNull(productOrders.packetRequestId)
            )
          );
      } catch {
        console.error("packet-intake: orphan order cleanup failed");
      }
    }
    // Error class only. The submitted fields never reach the log.
    console.error(
      "packet-intake: store failed, intake refused",
      err instanceof Error ? err.name : "unknown"
    );
    return unavailable();
  }
}
