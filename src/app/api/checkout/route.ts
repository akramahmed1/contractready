import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import {
  APP_URL,
  checkoutIdempotencyKey,
  getStripe,
  isReferenceId,
  newReferenceId,
} from "@/lib/stripe";
import { PAID_TIERS, PRODUCTS, TIERS, isProductId, type TierId } from "@/lib/tiers";
import { ACK_VERSION } from "@/lib/ack";
import { checkWindowRateLimit } from "@/lib/ratelimit";
import { logEventWait } from "@/lib/analytics";
import { getDb, type Db } from "@/lib/db";
import { packetRequests, productOrders, subscriptions, users } from "@/db/schema";

/**
 * Checkout for BidReceipt products (packet, monitoring) and, for backward
 * compatibility, legacy tier plans. Prices always come from
 * src/lib/tiers.ts on the server; any price sent by the client is
 * ignored.
 *
 * Order row first: a product order exists in product_orders before any
 * Stripe session is created, and its reference id travels in Checkout
 * metadata and client_reference_id. The webhook and reconciliation
 * match payment to that row, never to an email address. Checkout
 * creation carries a Stripe idempotency key derived from buyer, item,
 * and attempt, so double clicks replay one session.
 *
 * Stripe is TEST mode only. When STRIPE_SECRET_KEY is missing (or is
 * not a test key), checkout degrades gracefully with a clear 503
 * message instead of failing with a generic error. No live keys should
 * ever be configured until launch is explicitly approved.
 */

type OrderRow = typeof productOrders.$inferSelect;

const ATTEMPT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
/** How long an unreferenced packet order is reused for double clicks. */
const REUSE_WINDOW_MS = 10 * 60 * 1000;

function cleanAttemptId(value: unknown): string | null {
  return typeof value === "string" && ATTEMPT_ID_RE.test(value) ? value : null;
}

async function ensureUser(db: Db, userId: string): Promise<void> {
  await db.insert(users).values({ id: userId }).onConflictDoNothing();
}

/**
 * Finds or creates the order row for this checkout attempt.
 * Packet with a reference id binds to the intake order (claiming it
 * for the signed-in buyer when it was anonymous). Monitoring reuses
 * the one open order per user. A client attempt id makes the whole
 * thing replay-safe; without one, a short reuse window covers double
 * clicks on the packet path.
 */
/** Reopens an order whose Checkout session has expired (24 hour
 * Stripe limit) with a fresh attempt, so replay never returns a dead
 * session URL. Returns the order unchanged when it is still fresh. */
async function reopenIfStale(db: Db, order: OrderRow, ackAtIso: string): Promise<OrderRow> {
  if (
    order.status !== "requested" ||
    Date.now() - order.createdAt.getTime() <= 23 * 60 * 60 * 1000
  ) {
    return order;
  }
  const updated = await db
    .update(productOrders)
    .set({
      checkoutAttempt: order.checkoutAttempt + 1,
      stripeSessionId: null,
      ackVersion: ACK_VERSION,
      ackAt: new Date(ackAtIso),
      updatedAt: new Date(),
    })
    .where(eq(productOrders.id, order.id))
    .returning();
  return updated[0] ?? order;
}

async function resolveOrder(
  db: Db,
  args: {
    userId: string;
    product: "packet" | "monitoring";
    referenceId: string | null;
    attemptId: string | null;
    ackAtIso: string;
  }
): Promise<{ order: OrderRow } | { error: string; status: number }> {
  const def = PRODUCTS[args.product];
  await ensureUser(db, args.userId);

  if (args.referenceId) {
    const rows = await db
      .select()
      .from(productOrders)
      .where(eq(productOrders.referenceId, args.referenceId))
      .limit(1);
    const order = rows[0];
    if (!order || order.product !== args.product) {
      return {
        error: "That reference id does not match an open order. Check it and try again.",
        status: 404,
      };
    }
    if (order.userId && order.userId !== args.userId) {
      return {
        error: "That reference id belongs to a different account.",
        status: 403,
      };
    }
    if (order.status === "paid" || order.status === "in_progress" || order.status === "delivered") {
      return {
        error: "That order is already paid. No second payment is needed.",
        status: 409,
      };
    }
    if (order.status === "refunded" || order.status === "canceled") {
      return {
        error: "That order is closed. Send a new intake to start a new order.",
        status: 409,
      };
    }
    // Claim an anonymous intake order and record this acknowledgment.
    // A failed attempt, or a requested order old enough that its
    // Checkout session has expired, reopens with a fresh attempt
    // number so the Stripe idempotency key differs from the dead
    // session and the acknowledgment timestamp is current.
    const stale =
      order.status === "requested" &&
      Date.now() - order.createdAt.getTime() > 23 * 60 * 60 * 1000;
    const reopening = order.status === "failed" || stale;
    const updated = await db
      .update(productOrders)
      .set({
        userId: args.userId,
        status: "requested",
        ackVersion: ACK_VERSION,
        ackAt: reopening ? new Date(args.ackAtIso) : order.ackAt ?? new Date(args.ackAtIso),
        checkoutAttempt: reopening ? order.checkoutAttempt + 1 : order.checkoutAttempt,
        stripeSessionId: reopening ? null : order.stripeSessionId,
        failureReason: null,
        updatedAt: new Date(),
      })
      .where(eq(productOrders.id, order.id))
      .returning();
    if (order.packetRequestId && !order.userId) {
      await db
        .update(packetRequests)
        .set({ userId: args.userId, updatedAt: new Date() })
        .where(eq(packetRequests.id, order.packetRequestId));
    }
    return { order: updated[0] ?? order };
  }

  const attemptKey = args.attemptId
    ? checkoutIdempotencyKey({
        userId: args.userId,
        item: args.product,
        attempt: args.attemptId,
      })
    : null;

  if (attemptKey) {
    const existing = await db
      .select()
      .from(productOrders)
      .where(eq(productOrders.checkoutAttemptKey, attemptKey))
      .limit(1);
    if (existing[0]) {
      if (existing[0].userId !== args.userId || existing[0].product !== args.product) {
        return { error: "That checkout attempt is not valid. Reload and try again.", status: 409 };
      }
      if (existing[0].status === "paid" || existing[0].status === "in_progress" || existing[0].status === "delivered") {
        return { error: "That order is already paid. No second payment is needed.", status: 409 };
      }
      if (existing[0].status === "refunded" || existing[0].status === "canceled") {
        return { error: "That order is closed. Reload the page to start a new order.", status: 409 };
      }
      if (existing[0].status === "failed") {
        const reopened = await db
          .update(productOrders)
          .set({
            status: "requested",
            checkoutAttempt: existing[0].checkoutAttempt + 1,
            stripeSessionId: null,
            ackVersion: ACK_VERSION,
            ackAt: new Date(args.ackAtIso),
            failureReason: null,
            updatedAt: new Date(),
          })
          .where(eq(productOrders.id, existing[0].id))
          .returning();
        return { order: reopened[0] ?? existing[0] };
      }
      return { order: await reopenIfStale(db, existing[0], args.ackAtIso) };
    }
  }

  if (args.product === "monitoring") {
    const entitled = await db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, args.userId),
          inArray(subscriptions.status, ["active", "trialing", "past_due"])
        )
      )
      .limit(1);
    if (entitled[0]) {
      return {
        error: "Monitoring is already active on this account. No second subscription is needed.",
        status: 409,
      };
    }
    const open = await db
      .select()
      .from(productOrders)
      .where(
        and(
          eq(productOrders.userId, args.userId),
          eq(productOrders.product, "monitoring"),
          eq(productOrders.status, "requested")
        )
      )
      .orderBy(desc(productOrders.createdAt))
      .limit(1);
    if (open[0]) return { order: await reopenIfStale(db, open[0], args.ackAtIso) };
  } else if (!attemptKey) {
    const recent = await db
      .select()
      .from(productOrders)
      .where(
        and(
          eq(productOrders.userId, args.userId),
          eq(productOrders.product, "packet"),
          eq(productOrders.status, "requested"),
          gt(productOrders.createdAt, new Date(Date.now() - REUSE_WINDOW_MS))
        )
      )
      .orderBy(desc(productOrders.createdAt))
      .limit(1);
    // Only reuse an order with no intake attached; an intake order is
    // a specific solicitation and must be named by reference id.
    if (recent[0] && !recent[0].packetRequestId) return { order: recent[0] };
  }

  const inserted = await db
    .insert(productOrders)
    .values({
      referenceId: newReferenceId(),
      userId: args.userId,
      product: args.product,
      status: "requested",
      expectedAmountCents: def.priceCents,
      currency: def.currency,
      checkoutAttemptKey: attemptKey,
      ackVersion: ACK_VERSION,
      ackAt: new Date(args.ackAtIso),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return { order: inserted[0] };

  // Lost a race against the attempt key or the one-open-monitoring
  // index. The winner's row is the order for this attempt.
  const winner = attemptKey
    ? await db
        .select()
        .from(productOrders)
        .where(eq(productOrders.checkoutAttemptKey, attemptKey))
        .limit(1)
    : await db
        .select()
        .from(productOrders)
        .where(
          and(
            eq(productOrders.userId, args.userId),
            eq(productOrders.product, args.product),
            eq(productOrders.status, "requested")
          )
        )
        .orderBy(desc(productOrders.createdAt))
        .limit(1);
  if (winner[0]) return { order: await reopenIfStale(db, winner[0], args.ackAtIso) };
  return {
    error: "Checkout could not be started. Please try again.",
    status: 503,
  };
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as {
      tier?: unknown;
      product?: unknown;
      acknowledged?: unknown;
      ackVersion?: unknown;
      referenceId?: unknown;
      attemptId?: unknown;
    } | null;

    const product = isProductId(body?.product) ? body.product : null;
    const tier = typeof body?.tier === "string" ? body.tier : "";
    const tierDef = !product ? PAID_TIERS.find((t) => t.id === tier) : undefined;
    if (!product && !tierDef) {
      return NextResponse.json(
        { error: "Please choose the evidence packet, monitoring, or a valid plan." },
        { status: 400 }
      );
    }
    if (body?.referenceId !== undefined && body.referenceId !== null && !isReferenceId(body.referenceId)) {
      return NextResponse.json(
        { error: "That reference id is not in the expected format." },
        { status: 400 }
      );
    }
    const referenceId = isReferenceId(body?.referenceId) ? body.referenceId : null;
    const attemptId = cleanAttemptId(body?.attemptId);

    // The buyer must acknowledge the terms. The checkbox lives on the
    // pricing and packet pages; the server re-checks it here.
    if (body?.acknowledged !== true || body?.ackVersion !== ACK_VERSION) {
      return NextResponse.json(
        { error: "Please confirm the acknowledgment before continuing to payment." },
        { status: 400 }
      );
    }

    const key = process.env.STRIPE_SECRET_KEY;
    if (!key || !key.startsWith("sk_test_")) {
      return NextResponse.json(
        {
          error:
            "Checkout is not enabled yet, so no payment was taken. BidReceipt is still in setup and test mode. The free ledger and checker are open, and you can send a packet intake request without paying today.",
        },
        { status: 503 }
      );
    }

    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json(
        { error: "Please sign in to continue to checkout." },
        { status: 401 }
      );
    }

    if (!(await checkWindowRateLimit({ key: `checkout:${userId}`, max: 10, windowMs: 60_000 })).allowed) {
      return NextResponse.json(
        { error: "Too many checkout attempts. Please wait a minute and try again." },
        { status: 429 }
      );
    }

    const stripe = getStripe();
    const ackAtIso = new Date().toISOString();

    if (product) {
      const def = PRODUCTS[product];
      // Fail closed: no order row, no payment session. A paid session
      // with nothing to bind to is the failure this design removes.
      if (!process.env.DATABASE_URL) {
        return NextResponse.json(
          {
            error:
              "Checkout is temporarily unavailable, so no payment was taken. Please try again shortly.",
          },
          { status: 503 }
        );
      }
      const db = getDb();
      let resolved: Awaited<ReturnType<typeof resolveOrder>>;
      try {
        resolved = await resolveOrder(db, {
          userId,
          product,
          referenceId,
          attemptId,
          ackAtIso,
        });
      } catch {
        console.error("checkout: order row could not be created");
        return NextResponse.json(
          {
            error:
              "Checkout is temporarily unavailable, so no payment was taken. Please try again shortly.",
          },
          { status: 503 }
        );
      }
      if ("error" in resolved) {
        return NextResponse.json(
          { error: resolved.error },
          { status: resolved.status }
        );
      }
      const order = resolved.order;
      // Acknowledgment values come from the order row so an idempotent
      // replay sends byte-identical session parameters.
      const metadata = {
        userId,
        product,
        referenceId: order.referenceId,
        ackVersion: order.ackVersion ?? ACK_VERSION,
        ackAt: (order.ackAt ?? new Date(ackAtIso)).toISOString(),
      };
      const session = await stripe.checkout.sessions.create(
        {
          mode: def.mode,
          client_reference_id: order.referenceId,
          line_items: [
            {
              price_data: {
                currency: order.currency,
                unit_amount: order.expectedAmountCents,
                ...(def.mode === "subscription"
                  ? { recurring: { interval: "month" as const } }
                  : {}),
                product_data: {
                  name: `BidReceipt ${def.name}`,
                  description: def.tagline,
                },
              },
              quantity: 1,
            },
          ],
          metadata,
          ...(def.mode === "subscription"
            ? { subscription_data: { metadata } }
            : { payment_intent_data: { metadata } }),
          success_url:
            product === "packet"
              ? `${APP_URL}/packet?checkout=success&referenceId=${order.referenceId}`
              : `${APP_URL}/pricing?checkout=success&referenceId=${order.referenceId}`,
          cancel_url: product === "packet" ? `${APP_URL}/packet` : `${APP_URL}/pricing`,
        },
        {
          idempotencyKey: checkoutIdempotencyKey({
            userId,
            item: product,
            attempt: `${order.referenceId}:${order.checkoutAttempt}`,
          }),
        }
      );
      try {
        await db
          .update(productOrders)
          .set({ stripeSessionId: session.id, updatedAt: new Date() })
          .where(eq(productOrders.id, order.id));
      } catch {
        // The session metadata still binds payment to the order; the
        // webhook and sweep match by reference id.
        console.error("checkout: session id could not be stored on order");
      }
      await logEventWait("checkout_started", "/api/checkout", userId, {
        product,
        referenceId: order.referenceId,
      });
      return NextResponse.json({ url: session.url, referenceId: order.referenceId });
    }

    // Legacy tier checkout. No order row; purchases remains the record.
    // The attempt bucket keeps a double click on one session while
    // still allowing a later repeat purchase. The acknowledgment
    // timestamp is the bucket start so an idempotent replay inside
    // the bucket sends identical session parameters; Stripe rejects
    // a reused idempotency key with different parameters.
    const bucketMs = 60_000;
    const bucket = Math.floor(Date.now() / bucketMs);
    const attempt = `${attemptId ?? "window"}:${bucket}`;
    const tierAckAtIso = new Date(bucket * bucketMs).toISOString();
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: TIERS[tier as TierId].priceCents,
              product_data: {
                name: `BidReceipt ${TIERS[tier as TierId].name}`,
                description: TIERS[tier as TierId].tagline,
              },
            },
            quantity: 1,
          },
        ],
        metadata: { userId, tier, ackVersion: ACK_VERSION, ackAt: tierAckAtIso },
        payment_intent_data: {
          metadata: { userId, tier, ackVersion: ACK_VERSION, ackAt: tierAckAtIso },
        },
        success_url: `${APP_URL}/dashboard?purchase=success`,
        cancel_url: `${APP_URL}/pricing`,
      },
      {
        idempotencyKey: checkoutIdempotencyKey({
          userId,
          item: `tier:${tier}`,
          attempt,
        }),
      }
    );

    await logEventWait("checkout_started", "/api/checkout", userId, { tier });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error(
      "checkout error",
      err instanceof Error ? err.name : "unknown"
    );
    return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 500 });
  }
}
