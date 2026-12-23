import { createHash, randomBytes } from "node:crypto";
import Stripe from "stripe";

/** Lazy Stripe client: throws at call time if STRIPE_SECRET_KEY is missing. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error("STRIPE_SECRET_KEY is not set");
  }
  return new Stripe(key, { apiVersion: "2025-02-24.acacia" });
}

export const APP_URL =
  process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

/**
 * Deterministic commerce helpers. Money decisions in this product are
 * never delegated to a model: every amount, currency, mode, and state
 * transition below is a pure function of verified Stripe fields and the
 * order row created before checkout.
 */

/** Order reference id: BR- plus 24 hex chars (96 bits). The old 8 hex
 * chars (32 bits) collide in the tens of thousands; this does not. */
export function newReferenceId(): string {
  return `BR-${randomBytes(12).toString("hex").toUpperCase()}`;
}

const REFERENCE_ID_RE = /^BR-[0-9A-F]{24}$/;

export function isReferenceId(value: unknown): value is string {
  return typeof value === "string" && REFERENCE_ID_RE.test(value);
}

/**
 * Stripe idempotency key for one checkout attempt. Derived from the
 * buyer, the thing being bought, and the attempt identity (order
 * reference plus attempt number, or a client attempt id), so a double
 * click or a network retry replays the same session instead of minting
 * a second payable one. Hashed so no user id rides in the key itself.
 */
export function checkoutIdempotencyKey(parts: {
  userId: string;
  item: string;
  attempt: string;
}): string {
  const digest = createHash("sha256")
    .update(`${parts.userId}|${parts.item}|${parts.attempt}`)
    .digest("hex")
    .slice(0, 40);
  return `checkout:${parts.item}:${digest}`;
}

/** The one order state machine, shared by packet and monitoring. */
export type OrderStatus =
  | "requested"
  | "paid"
  | "in_progress"
  | "delivered"
  | "refunded"
  | "failed"
  | "canceled";

const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  requested: ["paid", "failed", "canceled"],
  // A late async payment can still land after a failure mark.
  failed: ["paid", "canceled"],
  paid: ["in_progress", "delivered", "refunded", "canceled"],
  in_progress: ["delivered", "refunded"],
  delivered: ["refunded"],
  refunded: [],
  canceled: [],
};

export function canTransitionOrder(from: string, to: OrderStatus): boolean {
  const allowed = ORDER_TRANSITIONS[from as OrderStatus];
  return Array.isArray(allowed) && allowed.includes(to);
}

/** Statuses from which a verified paid session may mark the order paid. */
export function orderCanBecomePaid(status: string): boolean {
  return status === "requested" || status === "failed";
}

/** Statuses that already prove payment happened (idempotent no-op). */
export function orderAlreadyPaid(status: string): boolean {
  return status === "paid" || status === "in_progress" || status === "delivered";
}

export interface SessionLike {
  id: string;
  mode?: string | null;
  payment_status?: string | null;
  status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  livemode?: boolean | null;
  client_reference_id?: string | null;
  customer?: string | { id: string } | null;
  subscription?: string | { id: string } | null;
  payment_intent?: string | { id: string } | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null } | null;
  created?: number | null;
  metadata?: Record<string, string | undefined> | null;
}

export interface ExpectedSession {
  amountCents: number;
  currency: string;
  mode: "payment" | "subscription";
  userId?: string | null;
  product?: string | null;
  tier?: string | null;
  referenceId?: string | null;
  /** Expected livemode when the configured key tells us; null skips. */
  livemode?: boolean | null;
}

export interface SessionVerdict {
  ok: boolean;
  /** Reason codes only. Safe to persist and log; never carries PII. */
  reasons: string[];
}

/**
 * Verifies a Checkout session against what we expected to sell. Every
 * field must match before anything is granted: payment actually paid,
 * exact amount (a null amount is a failure, never replaced with the
 * catalog price), currency, mode, livemode, and metadata identity.
 */
export function verifyCheckoutSession(
  session: SessionLike,
  expected: ExpectedSession
): SessionVerdict {
  const reasons: string[] = [];
  if (session.payment_status !== "paid") reasons.push("payment_status_not_paid");
  if (typeof session.amount_total !== "number") {
    reasons.push("amount_missing");
  } else if (session.amount_total !== expected.amountCents) {
    reasons.push("amount_mismatch");
  }
  if ((session.currency ?? "").toLowerCase() !== expected.currency.toLowerCase()) {
    reasons.push("currency_mismatch");
  }
  if (session.mode !== expected.mode) reasons.push("mode_mismatch");
  if (
    expected.livemode !== null &&
    expected.livemode !== undefined &&
    typeof session.livemode === "boolean" &&
    session.livemode !== expected.livemode
  ) {
    reasons.push("livemode_mismatch");
  }
  const meta = session.metadata ?? {};
  if (expected.userId && meta.userId !== expected.userId) {
    reasons.push("metadata_user_mismatch");
  }
  if (expected.product && meta.product !== expected.product) {
    reasons.push("metadata_product_mismatch");
  }
  if (expected.tier && meta.tier !== expected.tier) {
    reasons.push("metadata_tier_mismatch");
  }
  if (expected.referenceId) {
    const named = meta.referenceId ?? session.client_reference_id ?? null;
    if (named !== expected.referenceId) reasons.push("metadata_reference_mismatch");
    if (
      meta.referenceId &&
      session.client_reference_id &&
      meta.referenceId !== session.client_reference_id
    ) {
      reasons.push("metadata_reference_conflict");
    }
  }
  return { ok: reasons.length === 0, reasons };
}

/** Expected livemode from the configured secret key, or null if unknown. */
export function expectedLivemode(): boolean | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (key.startsWith("sk_live_") || key.startsWith("rk_live_")) return true;
  if (key.startsWith("sk_test_") || key.startsWith("rk_test_")) return false;
  return null;
}

export type RefundScope = "none" | "partial" | "full" | "unknown";

/**
 * Partial versus full refund. Only a full refund revokes access or
 * moves an order to refunded. Unknown amounts never revoke anything;
 * they become a reconciliation case for a human.
 */
export function refundScope(
  amountCents: number | null | undefined,
  amountRefundedCents: number | null | undefined
): RefundScope {
  if (
    typeof amountCents !== "number" ||
    typeof amountRefundedCents !== "number" ||
    amountCents < 0 ||
    amountRefundedCents < 0
  ) {
    return "unknown";
  }
  if (amountRefundedCents === 0) return "none";
  if (amountRefundedCents >= amountCents) return "full";
  return "partial";
}

/** Stripe subscription statuses that still entitle the buyer. */
export function subscriptionEntitled(status: string | null | undefined): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

export const SUBSCRIPTION_STATUSES = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;

export function isSubscriptionStatus(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (SUBSCRIPTION_STATUSES as readonly string[]).includes(value)
  );
}

/** Extracts an id from a Stripe field that may be expanded or bare. */
export function stripeId(
  value: string | { id: string } | null | undefined
): string | null {
  if (typeof value === "string") return value;
  return value?.id ?? null;
}
