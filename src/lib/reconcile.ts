import { and, eq, inArray, or, sql } from "drizzle-orm";
import { getStripe } from "@/lib/stripe";
import {
  expectedLivemode,
  isReferenceId,
  isSubscriptionStatus,
  newReferenceId,
  orderAlreadyPaid,
  refundScope,
  stripeId,
  verifyCheckoutSession,
  type SessionLike,
} from "@/lib/stripe";
import { getDb, type Db } from "@/lib/db";
import {
  packetRequests,
  productOrders,
  purchases,
  reconcileCases,
  subscriptions,
  users,
} from "@/db/schema";
import { PAID_TIERS, PRODUCTS, TIERS, isProductId, type TierId } from "@/lib/tiers";
import { logEventWait } from "@/lib/analytics";

/**
 * Shared commerce fulfillment plus the reconciliation sweep.
 *
 * One fulfillment function serves the Stripe webhook and the sweep, so
 * auto-repair replays exactly the verified, idempotent transition the
 * webhook would have made. Product sessions diff against product_orders
 * (created before checkout, bound by reference id), legacy tier
 * sessions diff against purchases. A legitimate product sale is
 * therefore never a permanent false case: it either matches its order,
 * repairs its order, or becomes one deduped case with reason codes.
 */

export interface ReconcileMismatch {
  stripeSessionId: string;
  amountCents: number | null;
  customerEmail: string | null;
  tier: string | null;
  userId: string | null;
  createdAt: string;
  kind?: string;
  product?: string | null;
  referenceId?: string | null;
  detail?: string | null;
}

export interface ReconcileResult {
  checked: number;
  matched: number;
  mismatches: ReconcileMismatch[];
  casesPersisted: number;
  stripeReachable: boolean;
  error?: string;
  /** Orders or purchases the sweep fulfilled itself. */
  repaired: number;
  subscriptionsChecked: number;
  subscriptionsRepaired: number;
  /** True when a Stripe list hit the page cap; absence proves nothing. */
  truncated: boolean;
}

export interface CaseInput {
  kind: string;
  dedupeKey: string;
  stripeSessionId?: string | null;
  stripeObjectId?: string | null;
  referenceId?: string | null;
  product?: string | null;
  tier?: string | null;
  userId?: string | null;
  email?: string | null;
  amountCents?: number | null;
  sessionCreatedAt?: Date | null;
  detail?: string | null;
}

/** Batch-inserts cases; the dedupe key makes re-runs no-ops. */
export async function createReconcileCases(
  db: Db,
  cases: CaseInput[]
): Promise<number> {
  if (cases.length === 0) return 0;
  const byKey = new Map<string, CaseInput>();
  for (const c of cases) byKey.set(c.dedupeKey, c);
  const rows = [...byKey.values()].map((c) => ({
    kind: c.kind,
    dedupeKey: c.dedupeKey,
    stripeSessionId: c.stripeSessionId ?? null,
    stripeObjectId: c.stripeObjectId ?? null,
    referenceId: c.referenceId ?? null,
    product: c.product ?? null,
    tier: c.tier ?? null,
    userId: c.userId ?? null,
    email: c.email ?? null,
    amountCents: c.amountCents ?? null,
    sessionCreatedAt: c.sessionCreatedAt ?? null,
    detail: c.detail ?? null,
    status: "open",
  }));
  const inserted = await db
    .insert(reconcileCases)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: reconcileCases.id });
  return inserted.length;
}

async function recordCase(
  db: Db,
  input: CaseInput,
  deferred?: CaseInput[]
): Promise<void> {
  if (deferred) {
    deferred.push(input);
    return;
  }
  await createReconcileCases(db, [input]);
}

async function ensureUser(
  db: Db,
  userId: string,
  stripeCustomerId?: string | null
): Promise<void> {
  await db.insert(users).values({ id: userId }).onConflictDoNothing();
  if (stripeCustomerId) {
    await db
      .update(users)
      .set({ stripeCustomerId })
      .where(and(eq(users.id, userId), sql`${users.stripeCustomerId} IS NULL`));
  }
}

/** Acknowledgment audit from metadata. Never fabricates a timestamp. */
function parseAck(meta: Record<string, string | undefined>): {
  ackVersion: string | null;
  ackAt: Date | null;
} {
  const ackVersion = meta.ackVersion ?? null;
  if (!ackVersion || !meta.ackAt) return { ackVersion, ackAt: null };
  const parsed = new Date(meta.ackAt);
  return {
    ackVersion,
    ackAt: Number.isNaN(parsed.getTime()) ? null : parsed,
  };
}

type OrderRow = typeof productOrders.$inferSelect;

async function findOrderForSession(
  db: Db,
  session: SessionLike
): Promise<OrderRow | null> {
  const referenceId =
    session.metadata?.referenceId ?? session.client_reference_id ?? null;
  const conditions = [eq(productOrders.stripeSessionId, session.id)];
  if (referenceId) conditions.unshift(eq(productOrders.referenceId, referenceId));
  const rows = await db
    .select()
    .from(productOrders)
    .where(or(...conditions))
    .limit(2);
  if (rows.length === 0) return null;
  // Prefer the reference match; a session-id match with a different
  // reference is a mismatch the verifier will name.
  return rows.find((r) => r.referenceId === referenceId) ?? rows[0];
}

export interface FulfillOutcome {
  outcome: "fulfilled" | "already" | "case" | "ignored";
  /** True only when this call made the paid transition or insert. */
  transitioned: boolean;
  referenceId?: string | null;
  product?: string | null;
  tier?: string | null;
  detail?: string | null;
}

async function sendProductConfirmation(
  userId: string,
  product: "packet" | "monitoring",
  amountCents: number
): Promise<void> {
  try {
    const { sendEmail, productPurchaseEmail, getUserEmail } = await import(
      "@/lib/email"
    );
    const email = await getUserEmail(userId);
    if (!email) return;
    await sendEmail({
      to: email,
      userId,
      type: "product_purchase",
      template: productPurchaseEmail({
        productName: PRODUCTS[product].name,
        amount: `$${(amountCents / 100).toFixed(2)}`,
        subscription: PRODUCTS[product].mode === "subscription",
      }),
    });
  } catch {
    console.error("product purchase confirmation email failed");
  }
}

async function ensureSubscriptionRow(
  db: Db,
  order: OrderRow,
  stripeSubscriptionId: string,
  stripeCustomerId: string | null,
  status: string
): Promise<void> {
  if (!order.userId) return;
  await ensureUser(db, order.userId, stripeCustomerId);
  await db
    .insert(subscriptions)
    .values({
      orderId: order.id,
      userId: order.userId,
      product: order.product,
      stripeSubscriptionId,
      stripeCustomerId,
      status: isSubscriptionStatus(status) ? status : "incomplete",
      ackVersion: order.ackVersion,
      ackAt: order.ackAt,
    })
    .onConflictDoUpdate({
      target: subscriptions.stripeSubscriptionId,
      set: {
        // A subscription row created by an early subscription event
        // sits at incomplete until payment proves out. Verified paid
        // checkout upgrades exactly that state and no other.
        status: sql`CASE WHEN ${subscriptions.status} = 'incomplete' THEN ${status} ELSE ${subscriptions.status} END`,
        orderId: sql`COALESCE(${subscriptions.orderId}, ${order.id})`,
        updatedAt: new Date(),
      },
    });
}

async function fulfillProductSession(
  db: Db,
  session: SessionLike,
  product: "packet" | "monitoring",
  source: "webhook" | "reconcile",
  deferredCases?: CaseInput[]
): Promise<FulfillOutcome> {
  const meta = session.metadata ?? {};
  let order = await findOrderForSession(db, session);

  if (!order) {
    // The sweep may repair a session whose order row is missing (for
    // example a session created before order-first checkout shipped),
    // but only when metadata identity is complete and the session
    // verifies against the catalog. The webhook never invents an
    // order; it cases the session and the sweep decides.
    const def = PRODUCTS[product];
    const verdict = verifyCheckoutSession(session, {
      amountCents: def.priceCents,
      currency: def.currency,
      mode: def.mode,
      userId: meta.userId ?? null,
      product,
      livemode: expectedLivemode(),
    });
    if (source === "reconcile" && meta.userId && verdict.ok) {
      const referenceId = isReferenceId(meta.referenceId)
        ? meta.referenceId
        : newReferenceId();
      const ack = parseAck(meta);
      await ensureUser(db, meta.userId, stripeId(session.customer));
      const inserted = await db
        .insert(productOrders)
        .values({
          referenceId,
          userId: meta.userId,
          product,
          status: "requested",
          expectedAmountCents: def.priceCents,
          currency: def.currency,
          stripeSessionId: session.id,
          ackVersion: ack.ackVersion,
          ackAt: ack.ackAt,
        })
        .onConflictDoNothing()
        .returning();
      order = inserted[0] ?? (await findOrderForSession(db, session));
    }
    if (!order) {
      const detail = verdict.ok
        ? "order_row_missing"
        : `order_row_missing,${verdict.reasons.join(",")}`;
      await recordCase(
        db,
        {
          kind: "session_unmatched",
          dedupeKey: `session:${session.id}`,
          stripeSessionId: session.id,
          referenceId: isReferenceId(meta.referenceId) ? meta.referenceId : null,
          product,
          userId: meta.userId ?? null,
          email: session.customer_details?.email ?? session.customer_email ?? null,
          amountCents: session.amount_total ?? null,
          sessionCreatedAt: session.created ? new Date(session.created * 1000) : null,
          detail,
        },
        deferredCases
      );
      return { outcome: "case", transitioned: false, product, detail };
    }
  }

  const verdict = verifyCheckoutSession(session, {
    amountCents: order.expectedAmountCents,
    currency: order.currency,
    mode: PRODUCTS[product].mode,
    userId: order.userId,
    product: order.product,
    referenceId: order.referenceId,
    livemode: expectedLivemode(),
  });
  if (!verdict.ok) {
    // An unpaid completed session is async payment still in flight.
    // Nothing to grant, nothing to case; the async event decides.
    if (verdict.reasons.length === 1 && verdict.reasons[0] === "payment_status_not_paid") {
      return {
        outcome: "ignored",
        transitioned: false,
        referenceId: order.referenceId,
        product,
        detail: "payment_status_not_paid",
      };
    }
    const detail = verdict.reasons.join(",");
    await recordCase(
      db,
      {
        kind: "session_mismatch",
        dedupeKey: `session:${session.id}`,
        stripeSessionId: session.id,
        referenceId: order.referenceId,
        product,
        userId: order.userId,
        email: session.customer_details?.email ?? session.customer_email ?? null,
        amountCents: session.amount_total ?? null,
        sessionCreatedAt: session.created ? new Date(session.created * 1000) : null,
        detail,
      },
      deferredCases
    );
    return {
      outcome: "case",
      transitioned: false,
      referenceId: order.referenceId,
      product,
      detail,
    };
  }

  // Verified from here on. amount_total is a real number, never a
  // catalog fallback.
  const amountCents = session.amount_total as number;
  const paymentIntentId = stripeId(session.payment_intent);
  const stripeSubscriptionId = stripeId(session.subscription);
  const stripeCustomerId = stripeId(session.customer);
  const buyerId = order.userId ?? meta.userId ?? null;

  if (orderAlreadyPaid(order.status)) {
    // Idempotent replay: fill any Stripe ids the first pass missed,
    // send nothing again.
    await db
      .update(productOrders)
      .set({
        stripeSessionId: order.stripeSessionId ?? session.id,
        stripePaymentIntentId: order.stripePaymentIntentId ?? paymentIntentId,
        stripeSubscriptionId: order.stripeSubscriptionId ?? stripeSubscriptionId,
        stripeCustomerId: order.stripeCustomerId ?? stripeCustomerId,
        updatedAt: new Date(),
      })
      .where(eq(productOrders.id, order.id));
    if (product === "monitoring" && stripeSubscriptionId) {
      await ensureSubscriptionRow(db, order, stripeSubscriptionId, stripeCustomerId, "active");
    }
    return {
      outcome: "already",
      transitioned: false,
      referenceId: order.referenceId,
      product,
    };
  }

  if (order.status === "refunded" || order.status === "canceled") {
    // A verified paid session against a terminal order. The refunded
    // payment itself redelivering is not a case; new money is.
    if (order.stripeSessionId === session.id) {
      return {
        outcome: "already",
        transitioned: false,
        referenceId: order.referenceId,
        product,
      };
    }
    const detail = `paid_session_for_${order.status}_order`;
    await recordCase(
      db,
      {
        kind: "session_mismatch",
        dedupeKey: `session:${session.id}`,
        stripeSessionId: session.id,
        referenceId: order.referenceId,
        product,
        userId: order.userId,
        amountCents,
        sessionCreatedAt: session.created ? new Date(session.created * 1000) : null,
        detail,
      },
      deferredCases
    );
    return {
      outcome: "case",
      transitioned: false,
      referenceId: order.referenceId,
      product,
      detail,
    };
  }

  if (!buyerId) {
    const detail = "order_user_missing";
    await recordCase(
      db,
      {
        kind: "session_mismatch",
        dedupeKey: `session:${session.id}`,
        stripeSessionId: session.id,
        referenceId: order.referenceId,
        product,
        amountCents,
        detail,
      },
      deferredCases
    );
    return {
      outcome: "case",
      transitioned: false,
      referenceId: order.referenceId,
      product,
      detail,
    };
  }

  await ensureUser(db, buyerId, stripeCustomerId);
  const ack = parseAck(meta);
  const now = new Date();
  // Guarded transition: only requested or failed may become paid, so a
  // concurrent webhook and sweep cannot both claim the transition.
  const transitioned = await db
    .update(productOrders)
    .set({
      status: "paid",
      userId: buyerId,
      amountPaidCents: amountCents,
      stripeSessionId: session.id,
      stripePaymentIntentId: paymentIntentId,
      stripeSubscriptionId,
      stripeCustomerId,
      ackVersion: order.ackVersion ?? ack.ackVersion,
      ackAt: order.ackAt ?? ack.ackAt,
      paidAt: now,
      failureReason: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(productOrders.id, order.id),
        inArray(productOrders.status, ["requested", "failed"])
      )
    )
    .returning({ id: productOrders.id });

  if (transitioned.length === 0) {
    return {
      outcome: "already",
      transitioned: false,
      referenceId: order.referenceId,
      product,
    };
  }

  if (order.packetRequestId) {
    await db
      .update(packetRequests)
      .set({ status: "paid", userId: buyerId, updatedAt: now })
      .where(
        and(
          eq(packetRequests.id, order.packetRequestId),
          eq(packetRequests.status, "requested")
        )
      );
  }
  if (product === "monitoring" && stripeSubscriptionId) {
    // Paid subscription checkout means the first invoice paid. The
    // subscription events and the sweep keep this row exact after.
    await ensureSubscriptionRow(
      db,
      { ...order, userId: buyerId },
      stripeSubscriptionId,
      stripeCustomerId,
      "active"
    );
  }
  await logEventWait("purchase_completed", "/api/webhooks/stripe", buyerId, {
    product,
    referenceId: order.referenceId,
    source,
  });
  await sendProductConfirmation(buyerId, product, amountCents);
  return {
    outcome: "fulfilled",
    transitioned: true,
    referenceId: order.referenceId,
    product,
  };
}

async function fulfillTierSession(
  db: Db,
  session: SessionLike,
  tier: TierId,
  source: "webhook" | "reconcile",
  deferredCases?: CaseInput[]
): Promise<FulfillOutcome> {
  const meta = session.metadata ?? {};
  const def = TIERS[tier];
  const verdict = verifyCheckoutSession(session, {
    amountCents: def.priceCents,
    currency: "usd",
    mode: "payment",
    userId: meta.userId ?? null,
    tier,
    livemode: expectedLivemode(),
  });
  if (!meta.userId || !verdict.ok) {
    if (
      meta.userId &&
      verdict.reasons.length === 1 &&
      verdict.reasons[0] === "payment_status_not_paid"
    ) {
      return { outcome: "ignored", transitioned: false, tier, detail: verdict.reasons[0] };
    }
    const detail = !meta.userId
      ? "metadata_user_missing"
      : verdict.reasons.join(",");
    await recordCase(
      db,
      {
        kind: "session_mismatch",
        dedupeKey: `session:${session.id}`,
        stripeSessionId: session.id,
        tier,
        userId: meta.userId ?? null,
        email: session.customer_details?.email ?? session.customer_email ?? null,
        amountCents: session.amount_total ?? null,
        sessionCreatedAt: session.created ? new Date(session.created * 1000) : null,
        detail,
      },
      deferredCases
    );
    return { outcome: "case", transitioned: false, tier, detail };
  }

  const amountCents = session.amount_total as number;
  const ack = parseAck(meta);
  const expiresAt = new Date();
  expiresAt.setMonth(expiresAt.getMonth() + def.termMonths);
  await ensureUser(db, meta.userId, stripeId(session.customer));
  const inserted = await db
    .insert(purchases)
    .values({
      userId: meta.userId,
      tier,
      stripeSessionId: session.id,
      stripePaymentIntentId: stripeId(session.payment_intent),
      amountCents,
      currency: (session.currency ?? "usd").toLowerCase(),
      expiresAt,
      refunded: false,
      ackAt: ack.ackAt,
      ackVersion: ack.ackVersion,
    })
    .onConflictDoNothing()
    .returning({ id: purchases.id });

  if (inserted.length === 0) {
    return { outcome: "already", transitioned: false, tier };
  }
  await logEventWait("purchase_completed", "/api/webhooks/stripe", meta.userId, {
    tier,
    source,
  });
  try {
    const { sendEmail, purchaseConfirmationEmail, getUserEmail } = await import(
      "@/lib/email"
    );
    const email = await getUserEmail(meta.userId);
    if (email) {
      await sendEmail({
        to: email,
        userId: meta.userId,
        type: "purchase_confirmation",
        template: purchaseConfirmationEmail({
          tierName: def.name,
          amount: `$${(amountCents / 100).toFixed(2)}`,
          expires: expiresAt.toLocaleDateString(),
          termMonths: def.termMonths,
        }),
      });
    }
  } catch {
    console.error("purchase confirmation email failed");
  }
  return { outcome: "fulfilled", transitioned: true, tier };
}

/**
 * The shared fulfillment entry point. Routes by metadata: BidReceipt
 * products to product_orders, legacy tiers to purchases, anything else
 * to a deduped reconciliation case. Safe to replay any number of
 * times; email and analytics fire only on the real transition.
 */
export async function fulfillCheckoutSession(
  db: Db,
  session: SessionLike,
  source: "webhook" | "reconcile",
  deferredCases?: CaseInput[]
): Promise<FulfillOutcome> {
  const meta = session.metadata ?? {};
  if (isProductId(meta.product)) {
    return fulfillProductSession(db, session, meta.product, source, deferredCases);
  }
  if (PAID_TIERS.some((t) => t.id === meta.tier)) {
    return fulfillTierSession(db, session, meta.tier as TierId, source, deferredCases);
  }
  if (session.payment_status !== "paid") {
    return { outcome: "ignored", transitioned: false, detail: "payment_status_not_paid" };
  }
  const detail = "metadata_product_and_tier_missing";
  await recordCase(
    db,
    {
      kind: "session_unmatched",
      dedupeKey: `session:${session.id}`,
      stripeSessionId: session.id,
      userId: meta.userId ?? null,
      email: session.customer_details?.email ?? session.customer_email ?? null,
      amountCents: session.amount_total ?? null,
      sessionCreatedAt: session.created ? new Date(session.created * 1000) : null,
      detail,
    },
    deferredCases
  );
  return { outcome: "case", transitioned: false, detail };
}

/** Expired or async-failed session: requested order becomes failed or
 * canceled. Paid and terminal orders are never moved by this path. */
export async function markOrderSessionEnded(
  db: Db,
  session: SessionLike,
  toStatus: "failed" | "canceled",
  reason: string
): Promise<boolean> {
  const order = await findOrderForSession(db, session);
  if (!order) return false;
  if (order.stripeSessionId && order.stripeSessionId !== session.id) return false;
  const updated = await db
    .update(productOrders)
    .set({
      status: toStatus,
      failureReason: reason,
      canceledAt: toStatus === "canceled" ? new Date() : order.canceledAt,
      updatedAt: new Date(),
    })
    .where(
      and(eq(productOrders.id, order.id), eq(productOrders.status, "requested"))
    )
    .returning({ id: productOrders.id });
  return updated.length > 0;
}

export interface RefundInput {
  paymentIntentId: string | null;
  /** Stripe object id for case dedupe (charge or refund id). */
  objectId: string;
  refundId?: string | null;
  amountCents: number | null;
  amountRefundedCents: number | null;
  currency?: string | null;
}

/**
 * Applies a refund to the matching order and purchase. Partial refunds
 * record the amount and revoke nothing. Full refunds move the order to
 * refunded and mark the purchase refunded. A refund with no payment
 * intent, unknown amounts, a currency mismatch, or no matching row
 * becomes a reconciliation case instead of being silently processed.
 */
export async function applyRefund(
  db: Db,
  input: RefundInput,
  deferredCases?: CaseInput[]
): Promise<{ outcome: "applied" | "case"; scope: string; detail?: string }> {
  const scope = refundScope(input.amountCents, input.amountRefundedCents);
  if (!input.paymentIntentId || scope === "unknown") {
    const detail = !input.paymentIntentId
      ? "refund_without_payment_intent"
      : "refund_amount_unknown";
    await recordCase(
      db,
      {
        kind: "refund_unmatched",
        dedupeKey: `refund:${input.objectId}`,
        stripeObjectId: input.objectId,
        amountCents: input.amountRefundedCents,
        detail,
      },
      deferredCases
    );
    return { outcome: "case", scope, detail };
  }

  const [orderRows, purchaseRows] = await Promise.all([
    db
      .select()
      .from(productOrders)
      .where(eq(productOrders.stripePaymentIntentId, input.paymentIntentId))
      .limit(1),
    db
      .select()
      .from(purchases)
      .where(eq(purchases.stripePaymentIntentId, input.paymentIntentId))
      .limit(1),
  ]);
  const order = orderRows[0] ?? null;
  const purchase = purchaseRows[0] ?? null;

  if (!order && !purchase) {
    const detail = "refund_payment_intent_unmatched";
    await recordCase(
      db,
      {
        kind: "refund_unmatched",
        dedupeKey: `refund:${input.objectId}`,
        stripeObjectId: input.objectId,
        amountCents: input.amountRefundedCents,
        detail,
      },
      deferredCases
    );
    return { outcome: "case", scope, detail };
  }

  const expectedCurrency = (order?.currency ?? purchase?.currency ?? "usd").toLowerCase();
  if (input.currency && input.currency.toLowerCase() !== expectedCurrency) {
    const detail = "refund_currency_mismatch";
    await recordCase(
      db,
      {
        kind: "refund_unmatched",
        dedupeKey: `refund:${input.objectId}`,
        stripeObjectId: input.objectId,
        referenceId: order?.referenceId ?? null,
        product: order?.product ?? null,
        userId: order?.userId ?? purchase?.userId ?? null,
        amountCents: input.amountRefundedCents,
        detail,
      },
      deferredCases
    );
    return { outcome: "case", scope, detail };
  }

  const refundedCents = input.amountRefundedCents as number;
  const now = new Date();

  if (purchase) {
    const capped = Math.min(refundedCents, purchase.amountCents);
    if (scope === "full") {
      await db
        .update(purchases)
        .set({
          refunded: true,
          refundedAmountCents: capped,
          stripeRefundId: input.refundId ?? purchase.stripeRefundId,
        })
        .where(eq(purchases.id, purchase.id));
    } else if (scope === "partial") {
      // Monotonic: an out-of-order partial event never lowers the total.
      await db
        .update(purchases)
        .set({
          refundedAmountCents: sql`GREATEST(${purchases.refundedAmountCents}, ${capped})`,
          stripeRefundId: input.refundId ?? purchase.stripeRefundId,
        })
        .where(eq(purchases.id, purchase.id));
    }
  }

  if (order) {
    const paidBasis = order.amountPaidCents ?? input.amountCents ?? refundedCents;
    const capped = Math.min(refundedCents, paidBasis);
    if (scope === "full") {
      await db
        .update(productOrders)
        .set({
          status: "refunded",
          amountPaidCents: order.amountPaidCents ?? input.amountCents,
          refundedAmountCents: capped,
          failureReason: "full_refund",
          updatedAt: now,
        })
        .where(
          and(
            eq(productOrders.id, order.id),
            inArray(productOrders.status, [
              "requested",
              "failed",
              "paid",
              "in_progress",
              "delivered",
            ])
          )
        );
      if (order.packetRequestId) {
        await db
          .update(packetRequests)
          .set({ status: "refunded", updatedAt: now })
          .where(eq(packetRequests.id, order.packetRequestId));
      }
    } else if (scope === "partial") {
      await db
        .update(productOrders)
        .set({
          refundedAmountCents: sql`GREATEST(${productOrders.refundedAmountCents}, ${capped})`,
          updatedAt: now,
        })
        .where(eq(productOrders.id, order.id));
    }
  }

  return { outcome: "applied", scope };
}

export interface SubscriptionLike {
  id: string;
  status?: string | null;
  customer?: string | { id: string } | null;
  cancel_at_period_end?: boolean | null;
  current_period_start?: number | null;
  current_period_end?: number | null;
  canceled_at?: number | null;
  ended_at?: number | null;
  latest_invoice?: string | { id: string } | null;
  metadata?: Record<string, string | undefined> | null;
  items?: {
    data?: Array<{
      current_period_start?: number | null;
      current_period_end?: number | null;
    }>;
  } | null;
}

function periodBounds(sub: SubscriptionLike): {
  start: Date | null;
  end: Date | null;
} {
  const item = sub.items?.data?.[0];
  const start = sub.current_period_start ?? item?.current_period_start ?? null;
  const end = sub.current_period_end ?? item?.current_period_end ?? null;
  return {
    start: start ? new Date(start * 1000) : null,
    end: end ? new Date(end * 1000) : null,
  };
}

/**
 * Mirrors one Stripe subscription into the subscriptions table and
 * moves the linked order when the subscription truly ends. Renewal,
 * cancel-at-period-end, past_due, and deleted states all persist here.
 * An unidentifiable subscription becomes a case, never a guess.
 */
export async function applySubscription(
  db: Db,
  sub: SubscriptionLike,
  eventType: string,
  deferredCases?: CaseInput[]
): Promise<{ outcome: "applied" | "case"; created: boolean; detail?: string }> {
  const meta = sub.metadata ?? {};
  const deleted = eventType === "customer.subscription.deleted";
  const status = deleted
    ? "canceled"
    : isSubscriptionStatus(sub.status)
      ? sub.status
      : "incomplete";
  const { start, end } = periodBounds(sub);
  const customerId = stripeId(sub.customer);
  const now = new Date();

  const [existingRows, orderBySubRows] = await Promise.all([
    db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, sub.id))
      .limit(1),
    db
      .select()
      .from(productOrders)
      .where(eq(productOrders.stripeSubscriptionId, sub.id))
      .limit(1),
  ]);
  const existing = existingRows[0] ?? null;
  let order = orderBySubRows[0] ?? null;
  if (!order && existing?.orderId) {
    const rows = await db
      .select()
      .from(productOrders)
      .where(eq(productOrders.id, existing.orderId))
      .limit(1);
    order = rows[0] ?? null;
  }
  if (!order && isReferenceId(meta.referenceId)) {
    const rows = await db
      .select()
      .from(productOrders)
      .where(eq(productOrders.referenceId, meta.referenceId))
      .limit(1);
    order = rows[0] ?? null;
  }

  const userId = existing?.userId ?? order?.userId ?? meta.userId ?? null;
  if (!userId) {
    const detail = "subscription_user_unmatched";
    await recordCase(
      db,
      {
        kind: "subscription_unmatched",
        dedupeKey: `subscription:${sub.id}`,
        stripeObjectId: sub.id,
        referenceId: isReferenceId(meta.referenceId) ? meta.referenceId : null,
        product: "monitoring",
        detail,
      },
      deferredCases
    );
    return { outcome: "case", created: false, detail };
  }

  await ensureUser(db, userId, customerId);
  const ack = parseAck(meta);
  const values = {
    orderId: existing?.orderId ?? order?.id ?? null,
    userId,
    product: "monitoring",
    stripeSubscriptionId: sub.id,
    stripeCustomerId: customerId,
    status,
    cancelAtPeriodEnd: sub.cancel_at_period_end ?? false,
    currentPeriodStart: start ?? existing?.currentPeriodStart ?? null,
    currentPeriodEnd: end ?? existing?.currentPeriodEnd ?? null,
    lastInvoiceId: stripeId(sub.latest_invoice) ?? existing?.lastInvoiceId ?? null,
    canceledAt: sub.canceled_at
      ? new Date(sub.canceled_at * 1000)
      : existing?.canceledAt ?? null,
    endedAt: sub.ended_at
      ? new Date(sub.ended_at * 1000)
      : deleted
        ? now
        : existing?.endedAt ?? null,
    ackVersion: existing?.ackVersion ?? order?.ackVersion ?? ack.ackVersion,
    ackAt: existing?.ackAt ?? order?.ackAt ?? ack.ackAt,
    updatedAt: now,
  };
  const insertedSub = await db
    .insert(subscriptions)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: subscriptions.id });
  let created = insertedSub.length > 0;
  if (!created) {
    const updatedSub = await db
      .update(subscriptions)
      .set(values)
      .where(eq(subscriptions.stripeSubscriptionId, sub.id))
      .returning({ id: subscriptions.id });
    if (updatedSub.length === 0) {
      // Conflict was on order_id: this order already names a
      // different subscription. Case it instead of guessing.
      const detail = "subscription_order_conflict";
      await recordCase(
        db,
        {
          kind: "subscription_unmatched",
          dedupeKey: `subscription:${sub.id}`,
          stripeObjectId: sub.id,
          referenceId: order?.referenceId ?? null,
          product: "monitoring",
          userId,
          detail,
        },
        deferredCases
      );
      return { outcome: "case", created: false, detail };
    }
    created = false;
  }

  if (order && !order.stripeSubscriptionId) {
    await db
      .update(productOrders)
      .set({
        stripeSubscriptionId: sub.id,
        stripeCustomerId: order.stripeCustomerId ?? customerId,
        updatedAt: now,
      })
      .where(eq(productOrders.id, order.id));
  }

  // The order leaves 'paid' only when the subscription has actually
  // ended, not when a cancel is merely scheduled for period end.
  const ended =
    deleted || status === "canceled" || status === "incomplete_expired";
  if (order && ended && (order.status === "paid" || order.status === "requested" || order.status === "failed")) {
    await db
      .update(productOrders)
      .set({
        status: "canceled",
        canceledAt: values.endedAt ?? now,
        failureReason:
          status === "incomplete_expired"
            ? "subscription_incomplete_expired"
            : "subscription_ended",
        updatedAt: now,
      })
      .where(
        and(
          eq(productOrders.id, order.id),
          inArray(productOrders.status, ["paid", "requested", "failed"])
        )
      );
  }

  return { outcome: "applied", created };
}

export interface InvoiceLike {
  id: string;
  status?: string | null;
  amount_paid?: number | null;
  amount_due?: number | null;
  currency?: string | null;
  customer?: string | { id: string } | null;
  subscription?: string | { id: string } | null;
  parent?: {
    subscription_details?: {
      subscription?: string | { id: string } | null;
      metadata?: Record<string, string | undefined> | null;
    } | null;
  } | null;
  lines?: {
    data?: Array<{
      period?: { start?: number | null; end?: number | null } | null;
    }>;
  } | null;
}

function invoiceSubscriptionId(invoice: InvoiceLike): string | null {
  return (
    stripeId(invoice.subscription) ??
    stripeId(invoice.parent?.subscription_details?.subscription) ??
    null
  );
}

/**
 * invoice.paid and invoice.payment_failed. A paid first invoice can
 * mark a monitoring order paid when the Checkout event was missed;
 * renewals extend the stored period. Payment failure persists
 * past_due on the subscription and revokes nothing by itself.
 */
export async function applyInvoice(
  db: Db,
  invoice: InvoiceLike,
  eventType: "invoice.paid" | "invoice.payment_failed",
  deferredCases?: CaseInput[]
): Promise<{ outcome: "applied" | "case" | "ignored"; detail?: string }> {
  const stripeSubscriptionId = invoiceSubscriptionId(invoice);
  if (!stripeSubscriptionId) {
    return { outcome: "ignored", detail: "invoice_without_subscription" };
  }
  const now = new Date();
  const subRows = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1);
  let sub = subRows[0] ?? null;

  if (!sub) {
    // Try to identify it from invoice subscription metadata or the
    // order that already names this subscription.
    const meta = invoice.parent?.subscription_details?.metadata ?? {};
    const orderRows = await db
      .select()
      .from(productOrders)
      .where(eq(productOrders.stripeSubscriptionId, stripeSubscriptionId))
      .limit(1);
    const order = orderRows[0] ?? null;
    const userId = order?.userId ?? meta.userId ?? null;
    if (!userId) {
      const detail = "invoice_subscription_unmatched";
      await recordCase(
        db,
        {
          kind: "subscription_unmatched",
          dedupeKey: `invoice:${invoice.id}`,
          stripeObjectId: invoice.id,
          product: "monitoring",
          amountCents: invoice.amount_paid ?? invoice.amount_due ?? null,
          detail,
        },
        deferredCases
      );
      return { outcome: "case", detail };
    }
    await ensureUser(db, userId, stripeId(invoice.customer));
    const inserted = await db
      .insert(subscriptions)
      .values({
        orderId: order?.id ?? null,
        userId,
        product: "monitoring",
        stripeSubscriptionId,
        stripeCustomerId: stripeId(invoice.customer),
        status: "incomplete",
      })
      .onConflictDoNothing()
      .returning();
    sub = inserted[0] ?? null;
    if (!sub) {
      const again = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
        .limit(1);
      sub = again[0] ?? null;
    }
    if (!sub) return { outcome: "case", detail: "invoice_subscription_unmatched" };
  }

  if (eventType === "invoice.payment_failed") {
    const nextStatus =
      sub.status === "canceled" || sub.status === "unpaid"
        ? sub.status
        : "past_due";
    await db
      .update(subscriptions)
      .set({
        status: nextStatus,
        lastInvoiceId: invoice.id,
        lastPaymentFailedAt: now,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, sub.id));
    return { outcome: "applied" };
  }

  // invoice.paid
  const periods = (invoice.lines?.data ?? [])
    .map((line) => line.period)
    .filter((p): p is { start?: number | null; end?: number | null } => Boolean(p));
  const periodStart = periods.reduce<number | null>(
    (min, p) => (p.start && (min === null || p.start < min) ? p.start : min),
    null
  );
  const periodEnd = periods.reduce<number | null>(
    (max, p) => (p.end && (max === null || p.end > max) ? p.end : max),
    null
  );
  const nextStatus =
    sub.status === "canceled" ? sub.status : "active";
  await db
    .update(subscriptions)
    .set({
      status: nextStatus,
      lastInvoiceId: invoice.id,
      lastPaidInvoiceId: invoice.id,
      currentPeriodStart: periodStart
        ? new Date(periodStart * 1000)
        : sub.currentPeriodStart,
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : sub.currentPeriodEnd,
      updatedAt: now,
    })
    .where(eq(subscriptions.id, sub.id));

  // First paid invoice repairs an order whose Checkout event was lost.
  if (sub.orderId) {
    const orderRows = await db
      .select()
      .from(productOrders)
      .where(eq(productOrders.id, sub.orderId))
      .limit(1);
    const order = orderRows[0] ?? null;
    if (order && (order.status === "requested" || order.status === "failed")) {
      const amountOk =
        typeof invoice.amount_paid === "number" &&
        invoice.amount_paid === order.expectedAmountCents;
      const currencyOk =
        (invoice.currency ?? "").toLowerCase() === order.currency.toLowerCase();
      if (!amountOk || !currencyOk) {
        const detail = !amountOk
          ? "invoice_amount_mismatch"
          : "invoice_currency_mismatch";
        await recordCase(
          db,
          {
            kind: "session_mismatch",
            dedupeKey: `invoice:${invoice.id}`,
            stripeObjectId: invoice.id,
            referenceId: order.referenceId,
            product: order.product,
            userId: order.userId,
            amountCents: invoice.amount_paid ?? null,
            detail,
          },
          deferredCases
        );
        return { outcome: "case", detail };
      }
      const transitioned = await db
        .update(productOrders)
        .set({
          status: "paid",
          amountPaidCents: invoice.amount_paid,
          stripeSubscriptionId,
          stripeCustomerId: order.stripeCustomerId ?? stripeId(invoice.customer),
          paidAt: now,
          failureReason: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(productOrders.id, order.id),
            inArray(productOrders.status, ["requested", "failed"])
          )
        )
        .returning({ id: productOrders.id });
      if (transitioned.length > 0) {
        // Invoice beat the Checkout event. Confirmation fires here so
        // it is not lost; the later session event sees already-paid
        // and sends nothing.
        await logEventWait("purchase_completed", "/api/webhooks/stripe", sub.userId, {
          product: "monitoring",
          referenceId: order.referenceId,
          source: "invoice",
        });
        await sendProductConfirmation(
          sub.userId,
          "monitoring",
          invoice.amount_paid as number
        );
      }
    }
  }
  return { outcome: "applied" };
}

const MAX_PAGES = 10;

/**
 * Reconciliation sweep. Diffs paid Stripe Checkout sessions in the
 * window against product_orders (packet and monitoring) and purchases
 * (legacy tiers), auto-repairs anything the shared fulfillment
 * function can verify, and batch-inserts one deduped case per
 * unrepairable session. Also diffs Stripe subscriptions against the
 * subscriptions table so renewal, cancel, and past-due state cannot
 * drift silently. Reads are batched; the only per-row writes are real
 * repairs.
 */
export async function runReconciliation(daysBack = 7): Promise<ReconcileResult> {
  const empty: ReconcileResult = {
    checked: 0,
    matched: 0,
    mismatches: [],
    casesPersisted: 0,
    stripeReachable: false,
    repaired: 0,
    subscriptionsChecked: 0,
    subscriptionsRepaired: 0,
    truncated: false,
  };
  if (!process.env.STRIPE_SECRET_KEY) {
    return { ...empty, error: "STRIPE_SECRET_KEY is not configured." };
  }

  const since = Math.floor(Date.now() / 1000) - daysBack * 24 * 60 * 60;
  const stripe = getStripe();
  const paid: SessionLike[] = [];
  const stripeSubs: SubscriptionLike[] = [];
  let truncated = false;

  try {
    let startingAfter: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const list = await stripe.checkout.sessions.list({
        created: { gte: since },
        limit: 100,
        starting_after: startingAfter,
      });
      for (const s of list.data) {
        if (s.payment_status === "paid") paid.push(s as unknown as SessionLike);
      }
      if (!list.has_more || list.data.length === 0) break;
      startingAfter = list.data[list.data.length - 1].id;
      if (page === MAX_PAGES - 1) truncated = true;
    }
    let subAfter: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const list = await stripe.subscriptions.list({
        status: "all",
        limit: 100,
        starting_after: subAfter,
      });
      for (const s of list.data) stripeSubs.push(s as unknown as SubscriptionLike);
      if (!list.has_more || list.data.length === 0) break;
      subAfter = list.data[list.data.length - 1].id;
      if (page === MAX_PAGES - 1) truncated = true;
    }
  } catch (err) {
    return {
      ...empty,
      error: err instanceof Error ? err.message : "Stripe API error",
    };
  }

  const db = getDb();
  const deferredCases: CaseInput[] = [];
  const mismatches: ReconcileMismatch[] = [];
  let matched = 0;
  let repaired = 0;
  const settledSessionIds: string[] = [];

  // Batched lookups: orders by reference and session, purchases by
  // session. No per-session queries on the matched path.
  const sessionIds = paid.map((s) => s.id);
  const referenceIds = paid
    .map((s) => s.metadata?.referenceId ?? s.client_reference_id ?? null)
    .filter((r): r is string => Boolean(r));
  const [orderRows, purchaseRows] = await Promise.all([
    sessionIds.length > 0
      ? db
          .select()
          .from(productOrders)
          .where(
            or(
              inArray(productOrders.stripeSessionId, sessionIds),
              ...(referenceIds.length > 0
                ? [inArray(productOrders.referenceId, referenceIds)]
                : [])
            )
          )
      : Promise.resolve([] as OrderRow[]),
    sessionIds.length > 0
      ? db
          .select({ stripeSessionId: purchases.stripeSessionId })
          .from(purchases)
          .where(inArray(purchases.stripeSessionId, sessionIds))
      : Promise.resolve([] as Array<{ stripeSessionId: string | null }>),
  ]);
  const orderByReference = new Map(orderRows.map((o) => [o.referenceId, o]));
  const orderBySession = new Map(
    orderRows
      .filter((o) => o.stripeSessionId)
      .map((o) => [o.stripeSessionId as string, o])
  );
  const purchaseSessions = new Set(
    purchaseRows.map((p) => p.stripeSessionId).filter(Boolean)
  );

  for (const session of paid) {
    const meta = session.metadata ?? {};
    const referenceId = meta.referenceId ?? session.client_reference_id ?? null;
    const order =
      (referenceId ? orderByReference.get(referenceId) : undefined) ??
      orderBySession.get(session.id);

    // Fast matched path, still verified: a paid order whose verified
    // fields agree with the session needs no write at all.
    if (order && isProductId(meta.product) && orderAlreadyPaid(order.status)) {
      const verdict = verifyCheckoutSession(session, {
        amountCents: order.expectedAmountCents,
        currency: order.currency,
        mode: PRODUCTS[order.product as "packet" | "monitoring"].mode,
        userId: order.userId,
        product: order.product,
        referenceId: order.referenceId,
        livemode: expectedLivemode(),
      });
      if (verdict.ok) {
        matched += 1;
        settledSessionIds.push(session.id);
        continue;
      }
    }
    if (!isProductId(meta.product) && purchaseSessions.has(session.id)) {
      matched += 1;
      settledSessionIds.push(session.id);
      continue;
    }

    const result = await fulfillCheckoutSession(
      db,
      session,
      "reconcile",
      deferredCases
    );
    if (result.outcome === "fulfilled") {
      repaired += 1;
      settledSessionIds.push(session.id);
    } else if (result.outcome === "already") {
      matched += 1;
      settledSessionIds.push(session.id);
    } else if (result.outcome === "case") {
      mismatches.push({
        stripeSessionId: session.id,
        amountCents: session.amount_total ?? null,
        customerEmail:
          session.customer_details?.email ?? session.customer_email ?? null,
        tier: meta.tier ?? null,
        userId: meta.userId ?? null,
        createdAt: session.created
          ? new Date(session.created * 1000).toISOString()
          : new Date(0).toISOString(),
        kind:
          result.detail?.includes("order_row_missing") ||
          result.detail?.includes("metadata_product_and_tier_missing")
            ? "session_unmatched"
            : "session_mismatch",
        product: meta.product ?? null,
        referenceId: result.referenceId ?? referenceId,
        detail: result.detail ?? null,
      });
    }
  }

  // Subscriptions diff: repair missing or drifted rows, case the rest.
  let subscriptionsRepaired = 0;
  const stripeSubIds = stripeSubs.map((s) => s.id);
  const localSubs =
    stripeSubIds.length > 0
      ? await db
          .select()
          .from(subscriptions)
          .where(inArray(subscriptions.stripeSubscriptionId, stripeSubIds))
      : [];
  const localByStripeId = new Map(
    localSubs.map((s) => [s.stripeSubscriptionId, s])
  );
  for (const sub of stripeSubs) {
    const local = localByStripeId.get(sub.id);
    const { end } = periodBounds(sub);
    const drifted =
      !local ||
      local.status !== (isSubscriptionStatus(sub.status) ? sub.status : "incomplete") ||
      local.cancelAtPeriodEnd !== (sub.cancel_at_period_end ?? false) ||
      (end !== null &&
        (local.currentPeriodEnd?.getTime() ?? null) !== end.getTime());
    if (!drifted) continue;
    const result = await applySubscription(
      db,
      sub,
      "customer.subscription.updated",
      deferredCases
    );
    if (result.outcome === "applied") subscriptionsRepaired += 1;
  }
  if (!truncated) {
    // Local rows Stripe does not know about, only meaningful when the
    // Stripe list was complete.
    const allLocal = await db
      .select({
        stripeSubscriptionId: subscriptions.stripeSubscriptionId,
        status: subscriptions.status,
        userId: subscriptions.userId,
      })
      .from(subscriptions)
      .where(inArray(subscriptions.status, ["active", "trialing", "past_due"]));
    const known = new Set(stripeSubIds);
    for (const local of allLocal) {
      if (known.has(local.stripeSubscriptionId)) continue;
      deferredCases.push({
        kind: "subscription_unmatched",
        dedupeKey: `subscription:${local.stripeSubscriptionId}`,
        stripeObjectId: local.stripeSubscriptionId,
        product: "monitoring",
        userId: local.userId,
        detail: "local_subscription_missing_at_stripe",
      });
    }
  }

  const casesPersisted = await createReconcileCases(db, deferredCases);

  // Cases for sessions that now match or were repaired close in bulk.
  if (settledSessionIds.length > 0) {
    await db
      .update(reconcileCases)
      .set({
        status: "resolved",
        resolvedAt: new Date(),
        resolutionNote: "Matched or auto-repaired by reconciliation sweep",
      })
      .where(
        and(
          inArray(reconcileCases.stripeSessionId, settledSessionIds),
          eq(reconcileCases.status, "open")
        )
      );
  }

  return {
    checked: paid.length,
    matched,
    mismatches,
    casesPersisted,
    stripeReachable: true,
    repaired,
    subscriptionsChecked: stripeSubs.length,
    subscriptionsRepaired,
    truncated,
  };
}
