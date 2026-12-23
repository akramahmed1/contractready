import { NextResponse } from "next/server";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getStripe, stripeId, type SessionLike } from "@/lib/stripe";
import { getDb, type Db } from "@/lib/db";
import { stripeEvents } from "@/db/schema";
import {
  applyInvoice,
  applyRefund,
  applySubscription,
  createReconcileCases,
  fulfillCheckoutSession,
  markOrderSessionEnded,
  type InvoiceLike,
  type SubscriptionLike,
} from "@/lib/reconcile";

// App Router: no bodyParser config needed. We read the raw body via
// req.text() and verify the Stripe signature ourselves.
//
// Idempotency is enforced, not just recorded: the handler claims the
// event with an atomic transition to 'processing' before any work. A
// redelivery that finds 'processed', or a fresh claim held by another
// delivery, is acknowledged without re-running fulfillment, email, or
// analytics. 'failed' events and stale claims from a crashed handler
// can be reclaimed. Fulfillment itself is also idempotent, so the
// narrow crash window between work and mark-processed cannot double
// grant or double email.
//
// Money verification lives in the shared fulfillment function
// (src/lib/reconcile.ts): payment_status, exact amount, currency,
// mode, livemode, and metadata against the order row. Nothing here
// invents an amount.

const STALE_CLAIM_MS = 5 * 60 * 1000;

async function claimEvent(
  db: Db,
  eventId: string,
  eventType: string
): Promise<"claimed" | "duplicate"> {
  const now = new Date();
  const inserted = await db
    .insert(stripeEvents)
    .values({
      id: eventId,
      type: eventType,
      status: "processing",
      attempts: 1,
      claimedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: stripeEvents.id });
  if (inserted.length > 0) return "claimed";

  // Row exists. Reclaim only when the prior attempt failed, never
  // started, or its claim is stale enough that the handler crashed.
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);
  const reclaimed = await db
    .update(stripeEvents)
    .set({
      status: "processing",
      attempts: sql`${stripeEvents.attempts} + 1`,
      claimedAt: now,
      error: null,
    })
    .where(
      and(
        eq(stripeEvents.id, eventId),
        or(
          inArray(stripeEvents.status, ["received", "failed"]),
          and(
            eq(stripeEvents.status, "processing"),
            or(
              isNull(stripeEvents.claimedAt),
              lt(stripeEvents.claimedAt, staleBefore)
            )
          )
        )
      )
    )
    .returning({ id: stripeEvents.id });
  return reclaimed.length > 0 ? "claimed" : "duplicate";
}

async function markEvent(
  db: Db,
  id: string,
  status: "processed" | "failed",
  error?: string
) {
  try {
    await db
      .update(stripeEvents)
      .set({
        status,
        error: error ?? null,
        processedAt: status === "processed" ? new Date() : null,
      })
      .where(eq(stripeEvents.id, id));
  } catch {
    console.error("stripe webhook: could not mark event", id);
  }
}

interface ChargeLike {
  id: string;
  amount?: number | null;
  amount_refunded?: number | null;
  currency?: string | null;
  payment_intent?: string | { id: string } | null;
  refunds?: { data?: Array<{ id: string }> } | null;
}

interface RefundLike {
  id: string;
  amount?: number | null;
  currency?: string | null;
  payment_intent?: string | { id: string } | null;
  charge?: string | { id: string } | null;
  status?: string | null;
}

export async function POST(req: Request) {
  const sig = req.headers.get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!sig || !webhookSecret) {
    return NextResponse.json({ error: "Missing webhook signature or secret." }, { status: 400 });
  }

  let event: { id: string; type: string; data: { object: unknown } };
  try {
    const stripe = getStripe();
    const rawBody = await req.text();
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret) as typeof event;
  } catch {
    console.error("stripe webhook signature error");
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }

  const db = getDb();
  let claim: "claimed" | "duplicate";
  try {
    claim = await claimEvent(db, event.id, event.type);
  } catch {
    // If we cannot claim the event, ask Stripe to retry. Processing
    // without the claim would break the idempotency guarantee.
    console.error("stripe webhook: event claim failed", event.id);
    return NextResponse.json({ error: "Temporary error. Please retry." }, { status: 500 });
  }
  if (claim === "duplicate") {
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    const obj = event.data.object as Record<string, unknown>;

    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        await fulfillCheckoutSession(db, obj as unknown as SessionLike, "webhook");
        break;
      }
      case "checkout.session.expired": {
        await markOrderSessionEnded(
          db,
          obj as unknown as SessionLike,
          "failed",
          "checkout_session_expired"
        );
        break;
      }
      case "checkout.session.async_payment_failed": {
        await markOrderSessionEnded(
          db,
          obj as unknown as SessionLike,
          "failed",
          "async_payment_failed"
        );
        break;
      }
      case "charge.refunded": {
        const charge = obj as unknown as ChargeLike;
        await applyRefund(db, {
          paymentIntentId: stripeId(charge.payment_intent),
          objectId: charge.id,
          refundId: charge.refunds?.data?.[0]?.id ?? null,
          amountCents: charge.amount ?? null,
          amountRefundedCents: charge.amount_refunded ?? null,
          currency: charge.currency ?? null,
        });
        break;
      }
      case "refund.created":
      case "refund.updated": {
        const refund = obj as unknown as RefundLike;
        // A refund object alone does not say whether the charge is
        // now fully or partially refunded. Read the charge for the
        // totals; if that read fails, the event fails and Stripe
        // redelivers rather than us guessing at revocation.
        const chargeId = stripeId(refund.charge);
        let amountCents: number | null = null;
        let amountRefundedCents: number | null = null;
        let paymentIntentId = stripeId(refund.payment_intent);
        if (chargeId) {
          const charge = await getStripe().charges.retrieve(chargeId);
          amountCents = charge.amount;
          amountRefundedCents = charge.amount_refunded;
          paymentIntentId =
            paymentIntentId ??
            (typeof charge.payment_intent === "string"
              ? charge.payment_intent
              : charge.payment_intent?.id ?? null);
        }
        await applyRefund(db, {
          paymentIntentId,
          objectId: refund.id,
          refundId: refund.id,
          amountCents,
          amountRefundedCents,
          currency: refund.currency ?? null,
        });
        break;
      }
      case "charge.dispute.created":
      case "charge.dispute.closed": {
        const dispute = obj as {
          id: string;
          amount?: number | null;
          currency?: string | null;
          payment_intent?: string | { id: string } | null;
          charge?: string | { id: string } | null;
          status?: string | null;
        };
        // Access decisions on disputes belong to the operator with
        // the evidence in hand. Persist a case; revoke nothing here.
        await createReconcileCases(db, [
          {
            kind: "dispute",
            dedupeKey: `dispute:${dispute.id}:${event.type}`,
            stripeObjectId: dispute.id,
            amountCents: dispute.amount ?? null,
            detail: `dispute_${dispute.status ?? "unknown"}`,
          },
        ]);
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        await applySubscription(
          db,
          obj as unknown as SubscriptionLike,
          event.type
        );
        break;
      }
      case "invoice.paid":
      case "invoice.payment_failed": {
        await applyInvoice(db, obj as unknown as InvoiceLike, event.type);
        break;
      }
      default:
        // Unhandled types are acknowledged so Stripe does not retry
        // them forever. The event log keeps the record.
        break;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.name : "handler_error";
    console.error("stripe webhook handler error", event.id, event.type, msg);
    await markEvent(db, event.id, "failed", msg);
    // Retriable: the claim can be reclaimed on redelivery, and every
    // handler above is idempotent.
    return NextResponse.json({ error: "Temporary error. Please retry." }, { status: 500 });
  }

  await markEvent(db, event.id, "processed");
  return NextResponse.json({ received: true });
}
