-- Commerce orders (Stage 2, findings B1, B2, B5, B6, B11).
-- Order row first: product_orders is created before any Stripe Checkout
-- session, and its reference_id travels in Checkout metadata and
-- client_reference_id so payment, intake, refunds, and reconciliation
-- all bind to one row. subscriptions mirrors Stripe lifecycle state.
--
-- Written to be safe to run once against a database that may or may not
-- already have packet_requests (the Stage 1 table shipped in schema.ts
-- without a migration). Review before applying; this file was not run
-- against any real database by the author.

-- Users: Stripe customer for subscription and portal lookups.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "stripe_customer_id" text;
CREATE UNIQUE INDEX IF NOT EXISTS "users_stripe_customer_id_unique"
  ON "users" ("stripe_customer_id");

-- Legacy purchases: verified currency and partial-refund amount.
-- refunded stays the full-refund flag; a partial refund only raises
-- refunded_amount_cents.
ALTER TABLE "purchases" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'usd' NOT NULL;
ALTER TABLE "purchases" ADD COLUMN IF NOT EXISTS "refunded_amount_cents" integer DEFAULT 0 NOT NULL;
CREATE INDEX IF NOT EXISTS "purchases_payment_intent_idx"
  ON "purchases" ("stripe_payment_intent_id");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchases_amount_nonnegative') THEN
    ALTER TABLE "purchases"
      ADD CONSTRAINT "purchases_amount_nonnegative" CHECK ("amount_cents" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchases_refunded_amount_bounds') THEN
    ALTER TABLE "purchases"
      ADD CONSTRAINT "purchases_refunded_amount_bounds"
      CHECK ("refunded_amount_cents" >= 0 AND "refunded_amount_cents" <= "amount_cents");
  END IF;
END $$;

-- Webhook claim columns: atomic claim transition enforces idempotency.
ALTER TABLE "stripe_events" ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL;
ALTER TABLE "stripe_events" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp;
ALTER TABLE "stripe_events" ADD COLUMN IF NOT EXISTS "processed_at" timestamp;

-- Reconcile cases: dedupe key plus kinds beyond unmatched sessions
-- (refund, dispute, subscription), which may have no Checkout session.
ALTER TABLE "reconcile_cases" ALTER COLUMN "stripe_session_id" DROP NOT NULL;
ALTER TABLE "reconcile_cases" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'session_unmatched' NOT NULL;
ALTER TABLE "reconcile_cases" ADD COLUMN IF NOT EXISTS "dedupe_key" text;
ALTER TABLE "reconcile_cases" ADD COLUMN IF NOT EXISTS "stripe_object_id" text;
ALTER TABLE "reconcile_cases" ADD COLUMN IF NOT EXISTS "reference_id" text;
ALTER TABLE "reconcile_cases" ADD COLUMN IF NOT EXISTS "product" text;
ALTER TABLE "reconcile_cases" ADD COLUMN IF NOT EXISTS "detail" text;
UPDATE "reconcile_cases"
  SET "dedupe_key" = 'session:' || "stripe_session_id"
  WHERE "dedupe_key" IS NULL AND "stripe_session_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "reconcile_cases_dedupe_key_unique"
  ON "reconcile_cases" ("dedupe_key");
CREATE INDEX IF NOT EXISTS "reconcile_cases_reference_idx"
  ON "reconcile_cases" ("reference_id");

-- Packet intake. Created here if Stage 1 never migrated it; order_id is
-- added after product_orders exists because the two tables reference
-- each other.
CREATE TABLE IF NOT EXISTS "packet_requests" (
  "id" serial PRIMARY KEY NOT NULL,
  "reference_id" text NOT NULL,
  "user_id" text,
  "company_name" text NOT NULL,
  "uei" text,
  "solicitation" text NOT NULL,
  "naics" text,
  "set_aside_type" text,
  "contact_email" text NOT NULL,
  "notes" text,
  "status" text DEFAULT 'requested' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "packet_requests_reference_id_unique" UNIQUE ("reference_id")
);
CREATE INDEX IF NOT EXISTS "packet_requests_email_idx" ON "packet_requests" ("contact_email");
CREATE INDEX IF NOT EXISTS "packet_requests_status_idx" ON "packet_requests" ("status");
CREATE INDEX IF NOT EXISTS "packet_requests_user_idx" ON "packet_requests" ("user_id");

-- Product orders: one state machine for packet and monitoring.
-- requested -> paid -> in_progress -> delivered, plus refunded (full
-- refund only), failed, and canceled.
CREATE TABLE IF NOT EXISTS "product_orders" (
  "id" serial PRIMARY KEY NOT NULL,
  "reference_id" text NOT NULL,
  "user_id" text REFERENCES "users" ("id"),
  "product" text NOT NULL,
  "status" text DEFAULT 'requested' NOT NULL,
  "expected_amount_cents" integer NOT NULL,
  "currency" text DEFAULT 'usd' NOT NULL,
  "amount_paid_cents" integer,
  "refunded_amount_cents" integer DEFAULT 0 NOT NULL,
  "stripe_session_id" text,
  "stripe_payment_intent_id" text,
  "stripe_subscription_id" text,
  "stripe_customer_id" text,
  "checkout_attempt_key" text,
  "checkout_attempt" integer DEFAULT 1 NOT NULL,
  "packet_request_id" integer REFERENCES "packet_requests" ("id"),
  "ack_version" text,
  "ack_at" timestamp,
  "paid_at" timestamp,
  "delivered_at" timestamp,
  "canceled_at" timestamp,
  "failure_reason" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "product_orders_reference_id_unique" UNIQUE ("reference_id"),
  CONSTRAINT "product_orders_stripe_session_id_unique" UNIQUE ("stripe_session_id"),
  CONSTRAINT "product_orders_checkout_attempt_key_unique" UNIQUE ("checkout_attempt_key"),
  CONSTRAINT "product_orders_product" CHECK ("product" IN ('packet', 'monitoring')),
  CONSTRAINT "product_orders_status" CHECK (
    "status" IN ('requested', 'paid', 'in_progress', 'delivered', 'refunded', 'failed', 'canceled')
  ),
  CONSTRAINT "product_orders_expected_nonnegative" CHECK ("expected_amount_cents" >= 0),
  CONSTRAINT "product_orders_refunded_bounds" CHECK (
    "refunded_amount_cents" >= 0
    AND ("amount_paid_cents" IS NULL OR "refunded_amount_cents" <= "amount_paid_cents")
  )
);
CREATE INDEX IF NOT EXISTS "product_orders_user_idx" ON "product_orders" ("user_id");
CREATE INDEX IF NOT EXISTS "product_orders_status_idx" ON "product_orders" ("status");
CREATE INDEX IF NOT EXISTS "product_orders_payment_intent_idx"
  ON "product_orders" ("stripe_payment_intent_id");
CREATE INDEX IF NOT EXISTS "product_orders_subscription_idx"
  ON "product_orders" ("stripe_subscription_id");
-- One open monitoring order per user: concurrent checkout clicks
-- converge on a single order row.
CREATE UNIQUE INDEX IF NOT EXISTS "product_orders_open_monitoring_idx"
  ON "product_orders" ("user_id", "product")
  WHERE "product" = 'monitoring' AND "status" = 'requested';

-- Link intake to its order.
ALTER TABLE "packet_requests" ADD COLUMN IF NOT EXISTS "order_id" integer;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'packet_requests_order_id_fk'
  ) THEN
    ALTER TABLE "packet_requests"
      ADD CONSTRAINT "packet_requests_order_id_fk"
      FOREIGN KEY ("order_id") REFERENCES "product_orders" ("id");
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "packet_requests_order_idx" ON "packet_requests" ("order_id");

-- Monitoring subscriptions mirrored from Stripe.
CREATE TABLE IF NOT EXISTS "subscriptions" (
  "id" serial PRIMARY KEY NOT NULL,
  "order_id" integer UNIQUE REFERENCES "product_orders" ("id"),
  "user_id" text NOT NULL REFERENCES "users" ("id"),
  "product" text DEFAULT 'monitoring' NOT NULL,
  "stripe_subscription_id" text NOT NULL,
  "stripe_customer_id" text,
  "status" text DEFAULT 'incomplete' NOT NULL,
  "cancel_at_period_end" boolean DEFAULT false NOT NULL,
  "current_period_start" timestamp,
  "current_period_end" timestamp,
  "last_invoice_id" text,
  "last_paid_invoice_id" text,
  "last_payment_failed_at" timestamp,
  "canceled_at" timestamp,
  "ended_at" timestamp,
  "ack_version" text,
  "ack_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "subscriptions_stripe_subscription_id_unique" UNIQUE ("stripe_subscription_id"),
  CONSTRAINT "subscriptions_status" CHECK (
    "status" IN ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')
  )
);
CREATE INDEX IF NOT EXISTS "subscriptions_user_idx" ON "subscriptions" ("user_id");
CREATE INDEX IF NOT EXISTS "subscriptions_status_idx" ON "subscriptions" ("status");
CREATE INDEX IF NOT EXISTS "subscriptions_customer_idx" ON "subscriptions" ("stripe_customer_id");

CREATE TABLE IF NOT EXISTS "rate_limit_buckets" (
  "bucket_key" text PRIMARY KEY,
  "day" text NOT NULL,
  "count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
ALTER TABLE "opportunity_profiles" ADD COLUMN IF NOT EXISTS "expansion_suggestions" text;
ALTER TABLE "opportunity_profiles" ADD COLUMN IF NOT EXISTS "expansion_hash" text;
