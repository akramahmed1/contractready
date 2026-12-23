/**
 * Commerce unit tests (Stage 2: B1, B2, B5, B6, B11).
 *
 * Run via scripts/run-commerce-tests.sh, which compiles src/lib/tiers.ts
 * and src/lib/stripe.ts with the repo TypeScript and passes the output
 * dir as argv[2]. Plain node assert, no test framework. The pure money
 * logic is tested directly; route-level guarantees that need a live
 * database or Stripe (claim transition, guarded order transition) are
 * pinned by source assertions so a refactor cannot silently drop them.
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const base = process.argv[2];
if (!base) {
  console.error("usage: node scripts/test-commerce.mjs <compiled-output-dir>");
  process.exit(2);
}
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
function load(name) {
  const candidates = [
    path.join(base, "src", "lib", name + ".js"),
    path.join(base, "lib", name + ".js"),
    path.join(base, name + ".js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return require(candidate);
  }
  throw new Error("compiled module not found: " + name + " under " + base);
}

const stripe = load("stripe");
const tiers = load("tiers");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log("ok - " + name);
}

// --- Reference ids (B6: longer than the old 32-bit id) ---

test("reference id is BR- plus 24 hex chars and validates", () => {
  const id = stripe.newReferenceId();
  assert.match(id, /^BR-[0-9A-F]{24}$/);
  assert.strictEqual(stripe.isReferenceId(id), true);
  assert.strictEqual(stripe.isReferenceId("BR-ABCD1234"), false);
  assert.strictEqual(stripe.isReferenceId("br-" + "A".repeat(24)), false);
  assert.strictEqual(stripe.isReferenceId(null), false);
  assert.notStrictEqual(stripe.newReferenceId(), stripe.newReferenceId());
});

// --- Checkout idempotency keys (B11) ---

test("idempotency key is stable per attempt and differs across attempts", () => {
  const a = stripe.checkoutIdempotencyKey({ userId: "u1", item: "packet", attempt: "BR-X:1" });
  const b = stripe.checkoutIdempotencyKey({ userId: "u1", item: "packet", attempt: "BR-X:1" });
  const c = stripe.checkoutIdempotencyKey({ userId: "u1", item: "packet", attempt: "BR-X:2" });
  const d = stripe.checkoutIdempotencyKey({ userId: "u2", item: "packet", attempt: "BR-X:1" });
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
  assert.notStrictEqual(a, d);
  assert.ok(!a.includes("u1"), "key must not carry the raw user id");
});

// --- Order state machine (B1) ---

test("order state machine allows the packet path and blocks regressions", () => {
  assert.strictEqual(stripe.canTransitionOrder("requested", "paid"), true);
  assert.strictEqual(stripe.canTransitionOrder("paid", "in_progress"), true);
  assert.strictEqual(stripe.canTransitionOrder("in_progress", "delivered"), true);
  assert.strictEqual(stripe.canTransitionOrder("delivered", "refunded"), true);
  assert.strictEqual(stripe.canTransitionOrder("requested", "failed"), true);
  assert.strictEqual(stripe.canTransitionOrder("requested", "canceled"), true);
  assert.strictEqual(stripe.canTransitionOrder("paid", "canceled"), true);
  assert.strictEqual(stripe.canTransitionOrder("paid", "requested"), false);
  assert.strictEqual(stripe.canTransitionOrder("delivered", "paid"), false);
  assert.strictEqual(stripe.canTransitionOrder("refunded", "paid"), false);
  assert.strictEqual(stripe.canTransitionOrder("canceled", "paid"), false);
  assert.strictEqual(stripe.orderCanBecomePaid("requested"), true);
  assert.strictEqual(stripe.orderCanBecomePaid("failed"), true);
  assert.strictEqual(stripe.orderCanBecomePaid("refunded"), false);
  assert.strictEqual(stripe.orderAlreadyPaid("delivered"), true);
  assert.strictEqual(stripe.orderAlreadyPaid("requested"), false);
});

// --- Session verification (B11: no fabricated amount fallback) ---

const goodSession = {
  id: "cs_test_1",
  mode: "payment",
  payment_status: "paid",
  amount_total: 49900,
  currency: "usd",
  livemode: false,
  client_reference_id: "BR-" + "A".repeat(24),
  metadata: {
    userId: "user_1",
    product: "packet",
    referenceId: "BR-" + "A".repeat(24),
  },
};
const expected = {
  amountCents: 49900,
  currency: "usd",
  mode: "payment",
  userId: "user_1",
  product: "packet",
  referenceId: "BR-" + "A".repeat(24),
  livemode: false,
};

test("a fully matching paid session verifies", () => {
  assert.deepStrictEqual(stripe.verifyCheckoutSession(goodSession, expected), {
    ok: true,
    reasons: [],
  });
});

test("null amount fails instead of falling back to list price", () => {
  const v = stripe.verifyCheckoutSession({ ...goodSession, amount_total: null }, expected);
  assert.strictEqual(v.ok, false);
  assert.ok(v.reasons.includes("amount_missing"));
});

test("amount, currency, mode, payment status, livemode mismatches all fail", () => {
  const cases = [
    [{ amount_total: 100 }, "amount_mismatch"],
    [{ currency: "eur" }, "currency_mismatch"],
    [{ mode: "subscription" }, "mode_mismatch"],
    [{ payment_status: "unpaid" }, "payment_status_not_paid"],
    [{ livemode: true }, "livemode_mismatch"],
  ];
  for (const [patch, reason] of cases) {
    const v = stripe.verifyCheckoutSession({ ...goodSession, ...patch }, expected);
    assert.strictEqual(v.ok, false, reason);
    assert.ok(v.reasons.includes(reason), reason);
  }
});

test("metadata user, product, and reference mismatches fail", () => {
  const userBad = stripe.verifyCheckoutSession(
    { ...goodSession, metadata: { ...goodSession.metadata, userId: "user_2" } },
    expected
  );
  assert.ok(userBad.reasons.includes("metadata_user_mismatch"));
  const productBad = stripe.verifyCheckoutSession(
    { ...goodSession, metadata: { ...goodSession.metadata, product: "monitoring" } },
    expected
  );
  assert.ok(productBad.reasons.includes("metadata_product_mismatch"));
  const refBad = stripe.verifyCheckoutSession(
    { ...goodSession, metadata: { ...goodSession.metadata, referenceId: "BR-" + "B".repeat(24) } },
    expected
  );
  assert.strictEqual(refBad.ok, false);
});

test("monitoring expectation is subscription mode at 7900 usd", () => {
  assert.strictEqual(tiers.PRODUCTS.monitoring.mode, "subscription");
  assert.strictEqual(tiers.PRODUCTS.monitoring.priceCents, 7900);
  assert.strictEqual(tiers.PRODUCTS.monitoring.currency, "usd");
  assert.strictEqual(tiers.PRODUCTS.packet.priceCents, 49900);
  assert.strictEqual(tiers.PRODUCTS.packet.mode, "payment");
});

// --- Refund scope (B5: partial never revokes) ---

test("refund scope distinguishes none, partial, full, unknown", () => {
  assert.strictEqual(stripe.refundScope(49900, 0), "none");
  assert.strictEqual(stripe.refundScope(49900, 1000), "partial");
  assert.strictEqual(stripe.refundScope(49900, 49899), "partial");
  assert.strictEqual(stripe.refundScope(49900, 49900), "full");
  assert.strictEqual(stripe.refundScope(49900, 50000), "full");
  assert.strictEqual(stripe.refundScope(null, 49900), "unknown");
  assert.strictEqual(stripe.refundScope(49900, null), "unknown");
  assert.strictEqual(stripe.refundScope(49900, -1), "unknown");
});

test("subscription entitlement and status set", () => {
  assert.strictEqual(stripe.subscriptionEntitled("active"), true);
  assert.strictEqual(stripe.subscriptionEntitled("past_due"), true);
  assert.strictEqual(stripe.subscriptionEntitled("canceled"), false);
  assert.strictEqual(stripe.subscriptionEntitled("unpaid"), false);
  assert.strictEqual(stripe.isSubscriptionStatus("past_due"), true);
  assert.strictEqual(stripe.isSubscriptionStatus("bogus"), false);
});

// --- Source pins for database-bound guarantees ---

function source(rel) {
  return readFileSync(path.join(repo, rel), "utf8");
}

test("packet intake fails closed and logs no PII fields", () => {
  const intake = source("src/app/api/packet-intake/route.ts");
  assert.ok(intake.includes("status: 503"), "intake must return 503 on store failure");
  assert.ok(!intake.includes("packet_intake_unstored"), "no unstored log path");
  assert.ok(!/console\.(log|error)\([^)]*contactEmail/.test(intake));
  assert.ok(!/console\.(log|error)\([^)]*companyName/.test(intake));
  assert.ok(!intake.includes("randomUUID().slice(0, 8)"), "no short reference id");
  assert.ok(intake.includes("newReferenceId()"));
  assert.ok(intake.includes("productOrders"), "intake creates or links an order");
});

test("checkout creates the order first and binds reference plus idempotency", () => {
  const checkout = source("src/app/api/checkout/route.ts");
  assert.ok(checkout.includes("client_reference_id: order.referenceId"));
  assert.ok(checkout.includes("referenceId: order.referenceId"));
  assert.ok(checkout.includes("idempotencyKey: checkoutIdempotencyKey"));
  assert.ok(checkout.includes("subscription_data: { metadata }"));
  assert.ok(
    checkout.indexOf("resolveOrder") < checkout.indexOf("checkout.sessions.create"),
    "order resolution precedes session creation"
  );
});

test("webhook claims events and handles the lifecycle set", () => {
  const webhook = source("src/app/api/webhooks/stripe/route.ts");
  for (const type of [
    "checkout.session.completed",
    "checkout.session.expired",
    "checkout.session.async_payment_failed",
    "charge.refunded",
    "refund.created",
    "charge.dispute.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
    "invoice.paid",
    "invoice.payment_failed",
  ]) {
    assert.ok(webhook.includes(type), "webhook handles " + type);
  }
  assert.ok(webhook.includes("claimEvent"), "claim transition enforced");
  assert.ok(webhook.includes('"duplicate"'), "redelivery acknowledged as duplicate");
  assert.ok(!webhook.includes("?? PRODUCTS"), "no fabricated product amount");
  assert.ok(!webhook.includes("?? TIERS"), "no fabricated tier amount");
});

test("reconcile diffs orders, batch-inserts cases, and shares fulfillment", () => {
  const reconcile = source("src/lib/reconcile.ts");
  assert.ok(reconcile.includes("export async function fulfillCheckoutSession"));
  assert.ok(reconcile.includes("productOrders"), "diffs against order rows");
  assert.ok(reconcile.includes("createReconcileCases"), "batched case insert");
  assert.ok(reconcile.includes("onConflictDoNothing"));
  assert.ok(
    !/for \(const m of mismatches\)/.test(reconcile),
    "no per-case insert loop"
  );
  const webhook = source("src/app/api/webhooks/stripe/route.ts");
  assert.ok(webhook.includes("fulfillCheckoutSession"), "webhook shares fulfillment");
});

test("migration creates orders and subscriptions without touching live data", () => {
  const migration = source("drizzle/0010_commerce_orders.sql");
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS "product_orders"'));
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS "subscriptions"'));
  assert.ok(migration.includes("product_orders_open_monitoring_idx"));
  assert.ok(!/DROP TABLE|TRUNCATE|DELETE FROM/.test(migration));
});

test("no em or en dashes in commerce user-facing files", () => {
  for (const rel of [
    "src/app/packet/page.tsx",
    "src/app/api/checkout/route.ts",
    "src/app/api/packet-intake/route.ts",
  ]) {
    const text = source(rel);
    assert.ok(!text.includes("\u2014") && !text.includes("\u2013"), rel);
  }
});

console.log(`\n${passed} commerce tests passed`);
