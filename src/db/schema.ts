import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  text,
  timestamp,
  date,
  integer,
  boolean,
  check,
  index,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(), // Clerk user ID
    email: text("email"),
    // Durable RBAC role. 'customer' by default; 'admin' grants admin access.
    // The ADMIN_EMAILS env allowlist still works as a bootstrap fallback.
    role: text("role").notNull().default("customer"),
    // Stripe customer for subscription and portal lookups. Set by the
    // webhook or reconciliation when a verified session names it.
    stripeCustomerId: text("stripe_customer_id").unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("users_email_idx").on(t.email)]
);

export const purchases = pgTable(
  "purchases",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    tier: text("tier").notNull(), // TierId: starter | bidkit | growth | pro | allaccess
    stripeSessionId: text("stripe_session_id").unique(),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("usd"),
    purchasedAt: timestamp("purchased_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    // refunded means fully refunded (access revoked). A partial refund
    // only raises refundedAmountCents and never revokes access by itself.
    refunded: boolean("refunded").default(false).notNull(),
    refundedAmountCents: integer("refunded_amount_cents").default(0).notNull(),
    // Access revocation without a monetary refund. Used for reconciliation
    // recovery purchases that never had a Stripe payment intent, so no
    // money moved. Never mark these "refunded".
    accessRevoked: boolean("access_revoked").default(false).notNull(),
    // Stripe refund id created by the admin refund action (Stripe-confirmed
    // refunds only).
    stripeRefundId: text("stripe_refund_id"),
    // Checkout acknowledgment audit: when the buyer confirmed the
    // educational-product / no-auto-renewal terms, and which text version.
    ackAt: timestamp("ack_at"),
    ackVersion: text("ack_version"),
  },
  (t) => [
    index("purchases_user_id_idx").on(t.userId),
    // Refund and dispute webhooks look purchases up by payment intent.
    index("purchases_payment_intent_idx").on(t.stripePaymentIntentId),
    check("purchases_amount_nonnegative", sql`${t.amountCents} >= 0`),
    check(
      "purchases_refunded_amount_bounds",
      sql`${t.refundedAmountCents} >= 0 AND ${t.refundedAmountCents} <= ${t.amountCents}`
    ),
  ]
);

export const leads = pgTable("leads", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  source: text("source").notNull().default("free-checklist"),
  // Consent audit for the "send me the checklist + occasional updates" promise.
  consentVersion: text("consent_version"),
  unsubscribed: boolean("unsubscribed").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const bidKitRequests = pgTable(
  "bid_kit_requests",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    solicitationTitle: text("solicitation_title").notNull(),
    solicitationUrl: text("solicitation_url"),
    status: text("status").notNull().default("requested"), // requested | in_progress | delivered
    adminNotes: text("admin_notes"),
    deliveryUrl: text("delivery_url"),
    solicitationDueDate: date("solicitation_due_date"),
    inProgressAt: timestamp("in_progress_at"),
    revisionCount: integer("revision_count").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    deliveredAt: timestamp("delivered_at"),
  },
  (t) => [index("bid_kit_requests_user_id_idx").on(t.userId)]
);

/**
 * Business profile for opportunity matching. One row per user, updated in
 * place. Powers the tailored SAM.gov search pack on /dashboard/opportunities
 * and is visible to admins so written guidance can reference it.
 */
export const opportunityProfiles = pgTable(
  "opportunity_profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id),
    companyName: text("company_name"),
    naicsCodes: text("naics_codes"), // comma-separated, e.g. "541511, 541512"
    certifications: text("certifications"), // comma-separated labels, e.g. "8(a), HUBZone"
    state: text("state"), // 2-letter US state code for place-of-performance filtering
    keywords: text("keywords"), // comma-separated search keywords describing services
    capacityNotes: text("capacity_notes"),
    expansionSuggestions: text("expansion_suggestions"), // JSON, A1 pending suggestions
    expansionHash: text("expansion_hash"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  }
);

/**
 * Notification log: every transactional email the system attempts to send.
 * Needed for Phase 2 email. Status: sent | skipped (no provider configured)
 * | failed. Bodies are not stored, only the type and subject.
 */
export const notificationLog = pgTable(
  "notification_log",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id"),
    email: text("email").notNull(),
    type: text("type").notNull(), // welcome | purchase_confirmation | checklist_delivery | bidkit_received | bidkit_status | bidkit_delivered
    subject: text("subject").notNull(),
    status: text("status").notNull().default("skipped"), // sent | skipped | failed
    error: text("error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("notification_log_user_idx").on(t.userId)]
);

/**
 * Lesson progress. One row per (user, lesson): started when the
 * lesson is first opened, completed when the user marks it done.
 * Used for resume behavior and as refund-review evidence ("accessed more
 * than 50% of included lessons").
 */
export const lessonProgress = pgTable(
  "lesson_progress",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    slug: text("slug").notNull(),
    status: text("status").notNull().default("started"), // started | completed
    startedAt: timestamp("started_at").defaultNow().notNull(),
    completedAt: timestamp("completed_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.slug] }),
    index("lesson_progress_user_idx").on(t.userId),
    index("lesson_progress_updated_idx").on(t.updatedAt),
  ]
);

/**
 * Readiness self-assessment. One row per user, updated in place.
 * Powers the Contract Readiness Score on the dashboard: the member's
 * self-reported SAM.gov status, business foundations, and bidding toolkit,
 * combined with real lesson progress and activity data.
 */
export const readinessAssessments = pgTable("readiness_assessments", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  samStatus: text("sam_status").notNull().default("not_started"), // not_started | gathering_docs | submitted | active
  hasUei: boolean("has_uei").default(false).notNull(),
  hasEntity: boolean("has_entity").default(false).notNull(),
  hasNaics: boolean("has_naics").default(false).notNull(),
  hasSamLogin: boolean("has_sam_login").default(false).notNull(),
  hasCapabilityStatement: boolean("has_capability_statement").default(false).notNull(),
  hasPastPerformance: boolean("has_past_performance").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Reconciliation cases: money events at Stripe that could not be matched
 * or auto-repaired against an order or purchase row, persisted so they
 * survive across sweeps and can be reviewed by an admin.
 * Kind: session_unmatched | session_mismatch | refund_unmatched |
 * dispute | subscription_unmatched. dedupe_key is the idempotency key
 * (for example "session:cs_..." or "refund:re_..."), so re-running a
 * sweep or redelivering a webhook never duplicates a case. Cases that
 * the sweep can repair deterministically never land here.
 * Status: open | resolved | ignored.
 */
export const reconcileCases = pgTable(
  "reconcile_cases",
  {
    id: serial("id").primaryKey(),
    // Nullable: refund, dispute, and subscription cases may have no
    // Checkout session. Session cases keep the session id for the admin
    // grant-access recovery path.
    stripeSessionId: text("stripe_session_id").unique(),
    kind: text("kind").notNull().default("session_unmatched"),
    dedupeKey: text("dedupe_key").unique(),
    stripeObjectId: text("stripe_object_id"),
    referenceId: text("reference_id"),
    product: text("product"), // packet | monitoring, when known
    detail: text("detail"), // machine-readable reason codes, never PII
    userId: text("user_id"),
    email: text("email"),
    tier: text("tier"),
    amountCents: integer("amount_cents"),
    sessionCreatedAt: timestamp("session_created_at"),
    status: text("status").notNull().default("open"), // open | resolved | ignored
    resolvedAt: timestamp("resolved_at"),
    resolutionNote: text("resolution_note"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("reconcile_cases_status_idx").on(t.status),
    index("reconcile_cases_reference_idx").on(t.referenceId),
  ]
);

/**
 * Stripe webhook event log and claim table. One row per event id. The
 * handler claims an event with an atomic transition to 'processing'
 * before doing any work, so a redelivery that finds 'processed' (or a
 * fresh 'processing' claim) is acknowledged without re-running
 * fulfillment, email, or analytics. 'failed' events and stale
 * 'processing' claims (crashed handler) can be reclaimed on redelivery.
 * Status: received | processing | processed | failed.
 */
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(), // Stripe event id, e.g. evt_...
  type: text("type").notNull(),
  status: text("status").notNull().default("received"),
  attempts: integer("attempts").default(0).notNull(),
  claimedAt: timestamp("claimed_at"),
  processedAt: timestamp("processed_at"),
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

/**
 * First-party analytics events. No cookies, no third-party trackers: events
 * are logged server-side on key actions (page views of marketing pages,
 * lesson views, template downloads, checkout starts, purchases, bid-kit
 * requests, checklist signups). Powers the admin analytics dashboard.
 */
export const analyticsEvents = pgTable(
  "analytics_events",
  {
    id: serial("id").primaryKey(),
    event: text("event").notNull(), // e.g. lesson_view, checkout_started
    path: text("path").notNull(), // request path, e.g. /dashboard/learn/starter-...
    userId: text("user_id"), // Clerk user id when signed in, else null
    meta: text("meta"), // optional small JSON string, e.g. {"tier":"starter"}
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("analytics_events_event_idx").on(t.event),
    index("analytics_events_created_at_idx").on(t.createdAt),
  ]
);

/**
 * Evidence packet intake requests (public form at /packet). No SAM.gov or
 * Login.gov credentials are ever requested or stored. The reference_id is
 * the product_orders reference for the same packet, shown to the
 * requester so they can quote it in follow-up mail and so checkout can
 * bind payment to this intake. order_id links the intake to its order
 * row; the order status is the authoritative money and work state
 * machine, and this row's status mirrors it for the work queue:
 * requested | paid | in_progress | delivered | declined | refunded.
 */
export const packetRequests = pgTable(
  "packet_requests",
  {
    id: serial("id").primaryKey(),
    referenceId: text("reference_id").notNull().unique(),
    // Set when the intake is created. Nullable only for rows written
    // before product_orders existed.
    orderId: integer("order_id").references((): any => productOrders.id),
    userId: text("user_id"), // Clerk user id when signed in, else null
    companyName: text("company_name").notNull(),
    uei: text("uei"),
    solicitation: text("solicitation").notNull(), // solicitation number and/or official URL, as given
    naics: text("naics"),
    setAsideType: text("set_aside_type"),
    contactEmail: text("contact_email").notNull(),
    notes: text("notes"),
    status: text("status").notNull().default("requested"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("packet_requests_email_idx").on(t.contactEmail),
    index("packet_requests_status_idx").on(t.status),
    index("packet_requests_order_idx").on(t.orderId),
    index("packet_requests_user_idx").on(t.userId),
  ]
);

/**
 * Product orders: one row per evidence packet or monitoring purchase,
 * created BEFORE any Stripe Checkout session exists. The reference_id
 * travels in Checkout metadata and client_reference_id, so the webhook
 * and the reconciliation sweep match payment to order by reference, not
 * by email or timing guesswork.
 *
 * One state machine for both products:
 *   requested -> paid -> in_progress -> delivered   (packet work)
 *   requested -> paid -> canceled                   (monitoring end)
 *   requested -> failed | canceled                  (unpaid, expired)
 *   paid | in_progress | delivered -> refunded      (full refund only)
 * A partial refund raises refunded_amount_cents and changes no status.
 * Monitoring renewals and past-due state live on the subscriptions row;
 * the order stays 'paid' while the subscription is entitled.
 */
export const productOrders = pgTable(
  "product_orders",
  {
    id: serial("id").primaryKey(),
    referenceId: text("reference_id").notNull().unique(),
    // Null only for an anonymous packet intake not yet claimed by a
    // signed-in buyer at checkout.
    userId: text("user_id").references(() => users.id),
    product: text("product").notNull(), // packet | monitoring
    status: text("status").notNull().default("requested"),
    expectedAmountCents: integer("expected_amount_cents").notNull(),
    currency: text("currency").notNull().default("usd"),
    // Verified amount from Stripe. Null until paid; never backfilled
    // from the catalog price.
    amountPaidCents: integer("amount_paid_cents"),
    refundedAmountCents: integer("refunded_amount_cents").default(0).notNull(),
    stripeSessionId: text("stripe_session_id").unique(),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    stripeCustomerId: text("stripe_customer_id"),
    // Client attempt identity for checkout idempotency. Unique so a
    // double submit reuses the same order and the same Stripe
    // idempotency key instead of minting a second payable session.
    checkoutAttemptKey: text("checkout_attempt_key").unique(),
    checkoutAttempt: integer("checkout_attempt").default(1).notNull(),
    packetRequestId: integer("packet_request_id").references(() => packetRequests.id),
    ackVersion: text("ack_version"),
    ackAt: timestamp("ack_at"),
    paidAt: timestamp("paid_at"),
    deliveredAt: timestamp("delivered_at"),
    canceledAt: timestamp("canceled_at"),
    failureReason: text("failure_reason"), // reason codes only, never PII
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("product_orders_user_idx").on(t.userId),
    index("product_orders_status_idx").on(t.status),
    index("product_orders_payment_intent_idx").on(t.stripePaymentIntentId),
    index("product_orders_subscription_idx").on(t.stripeSubscriptionId),
    // One open monitoring order per user, so concurrent checkout clicks
    // converge on a single order row even without a client attempt id.
    uniqueIndex("product_orders_open_monitoring_idx")
      .on(t.userId, t.product)
      .where(sql`${t.product} = 'monitoring' AND ${t.status} = 'requested'`),
    check("product_orders_product", sql`${t.product} IN ('packet', 'monitoring')`),
    check(
      "product_orders_status",
      sql`${t.status} IN ('requested', 'paid', 'in_progress', 'delivered', 'refunded', 'failed', 'canceled')`
    ),
    check("product_orders_expected_nonnegative", sql`${t.expectedAmountCents} >= 0`),
    check(
      "product_orders_refunded_bounds",
      sql`${t.refundedAmountCents} >= 0 AND (${t.amountPaidCents} IS NULL OR ${t.refundedAmountCents} <= ${t.amountPaidCents})`
    ),
  ]
);

/**
 * Monitoring subscriptions, mirrored from Stripe by the webhook and the
 * reconciliation sweep. Entitlement reads this table, never Stripe on
 * the request path. Status mirrors Stripe: incomplete |
 * incomplete_expired | trialing | active | past_due | canceled |
 * unpaid | paused.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .unique()
      .references(() => productOrders.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    product: text("product").notNull().default("monitoring"),
    stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
    stripeCustomerId: text("stripe_customer_id"),
    status: text("status").notNull().default("incomplete"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").default(false).notNull(),
    currentPeriodStart: timestamp("current_period_start"),
    currentPeriodEnd: timestamp("current_period_end"),
    lastInvoiceId: text("last_invoice_id"),
    lastPaidInvoiceId: text("last_paid_invoice_id"),
    lastPaymentFailedAt: timestamp("last_payment_failed_at"),
    canceledAt: timestamp("canceled_at"),
    endedAt: timestamp("ended_at"),
    ackVersion: text("ack_version"),
    ackAt: timestamp("ack_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("subscriptions_user_idx").on(t.userId),
    index("subscriptions_status_idx").on(t.status),
    index("subscriptions_customer_idx").on(t.stripeCustomerId),
    check(
      "subscriptions_status",
      sql`${t.status} IN ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')`
    ),
  ]
);

/** Persistent fixed-window rate limit buckets (hashed keys only). */
export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  bucketKey: text("bucket_key").primaryKey(),
  day: text("day").notNull(),
  count: integer("count").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
