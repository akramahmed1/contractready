import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { notificationLog, users } from "@/db/schema";

/**
 * Transactional email. Provider: Resend (ranked pick: simplest API,
 * generous free tier, no SDK needed). Set RESEND_API_KEY and
 * EMAIL_FROM (a verified sending domain, e.g. hello@getcontractready.com)
 * to actually send. Until then every call is logged as "skipped" and
 * nothing leaves the server, so triggers can be wired safely today.
 *
 * Every template is transactional (purchase, delivery, account), never
 * marketing, and carries the independence disclosure so no message can
 * be read as coming from a government agency.
 *
 * Security rules for templates: every interpolated value passes through
 * escapeHtml before it reaches the HTML body, status labels come from a
 * closed map (never a raw status string), subjects have line breaks
 * stripped, and links are built only from a validated APP_URL origin.
 * A user-supplied bid-kit title must never become live HTML in mail sent
 * from the product domain.
 */

const DISCLOSURE = `BidReceipt is an independent private service. It is not a government agency and is not affiliated with or endorsed by SAM.gov, the General Services Administration, the Small Business Administration, or any government agency. SAM.gov registration is free, and free help is available through APEX Accelerators. Eligibility output is evidence, not a determination. Fees are flat fees only, with no success fees. No registration, eligibility, award, earnings, or other outcome is guaranteed.`;

/** Escape a value for interpolation into HTML text or attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Subjects are plain text; strip line breaks so a value cannot inject headers. */
function sanitizeSubject(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/**
 * The validated origin for links in email, from APP_URL (falling back to
 * NEXT_PUBLIC_APP_URL, which the rest of the app uses). Only the origin
 * is kept: any path, query, or fragment in the env value is dropped, and
 * non-http(s) values are rejected. When no valid origin is configured
 * this logs an error and returns null, and templates omit the link
 * instead of sending a broken relative one.
 */
export function emailAppOrigin(): string | null {
  const raw = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (!raw) {
    console.error(
      "[email] APP_URL is not set; email links are omitted instead of sending broken relative links"
    );
    return null;
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
    return url.origin;
  } catch {
    console.error(
      "[email] APP_URL is not a valid http(s) URL; email links are omitted instead of sending broken links"
    );
    return null;
  }
}

/** An anchor to an app path, or plain text when no valid origin is set. */
function appLink(path: string, label: string): string {
  const origin = emailAppOrigin();
  if (!origin) return escapeHtml(label);
  return `<a href="${escapeHtml(origin + path)}">${escapeHtml(label)}</a>`;
}

function wrap(title: string, body: string): string {
  return `<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#1e293b;">
<h1 style="font-size:22px;color:#0f3d2e;">${escapeHtml(title)}</h1>
${body}
<hr style="margin:32px 0;border:none;border-top:1px solid #e2e8f0;" />
<p style="font-size:12px;color:#64748b;">${escapeHtml(DISCLOSURE)}</p>
</body></html>`;
}

export interface EmailTemplate {
  subject: string;
  html: string;
}

export function welcomeEmail(name?: string): EmailTemplate {
  return {
    subject: "Welcome to BidReceipt, here is how to start",
    html: wrap(
      "Welcome to BidReceipt",
      `<p>Hi${name ? ` ${escapeHtml(name)}` : ""},</p>
<p>Your account is ready. Here is the fastest path to value:</p>
<ol>
<li>Browse the free award ledger for your NAICS.</li>
<li>Run the free eligibility checker before chasing a solicitation.</li>
<li>When one solicitation matters, order an evidence packet for a flat fee.</li>
</ol>
<p>${appLink("/dashboard", "Go to your dashboard")}</p>
<p>SAM.gov itself is free to use, and free help is available through APEX Accelerators. BidReceipt sells evidence, not registration.</p>`
    ),
  };
}

export function purchaseConfirmationEmail(opts: {
  tierName: string;
  amount: string;
  expires: string;
  termMonths: number;
}): EmailTemplate {
  return {
    subject: sanitizeSubject(`Your BidReceipt ${opts.tierName} plan is active`),
    html: wrap(
      "Payment confirmed",
      `<p>Thanks, your <strong>${escapeHtml(opts.tierName)}</strong> plan is now active.</p>
<ul>
<li>Amount paid: ${escapeHtml(opts.amount)}</li>
<li>Access through: ${escapeHtml(opts.expires)}</li>
</ul>
<p>This is a one-time purchase for ${escapeHtml(String(opts.termMonths))} months of access. It does not auto-renew.</p>
<p>${appLink("/dashboard", "Start learning")}</p>`
    ),
  };
}

export function checklistDeliveryEmail(): EmailTemplate {
  return {
    subject: "Your SAM.gov registration prep checklist",
    html: wrap(
      "Your checklist download is ready",
      `<p>Here is the SAM.gov registration prep checklist you requested.</p>
<p>${appLink("/free-checklist", "Download the PDF again any time")}</p>
<p>When you are ready for the full walkthrough, the Starter plan covers registration end to end.</p>`
    ),
  };
}

export function bidKitReceivedEmail(title: string, promisedBy: string): EmailTemplate {
  return {
    subject: "We received your bid kit request",
    html: wrap(
      "Bid kit request received",
      `<p>We received your request for a bid kit on <strong>${escapeHtml(title)}</strong>.</p>
<p>Our team prepares every kit by hand: compliance checklist, templates, and a bid/no-bid worksheet, delivered to your dashboard by <strong>${escapeHtml(promisedBy)}</strong> (within 5 business days). If the solicitation changes before its due date, you get one revision.</p>
<p>BidReceipt does not submit bids, set pricing, or make certifications on your behalf.</p>`
    ),
  };
}

/**
 * Closed status map: the label always comes from this table, never from
 * the raw status string, so an unexpected status cannot inject content
 * into the subject or body. Unknown statuses get the generic label.
 */
const BID_KIT_STATUS_LABELS: Record<string, string> = {
  requested: "has been received",
  in_progress: "is now being prepared",
  delivered: "is ready",
};

export function bidKitStatusLabel(status: string): string {
  return BID_KIT_STATUS_LABELS[status] ?? "has been updated";
}

export function bidKitStatusEmail(title: string, status: string): EmailTemplate {
  const label = bidKitStatusLabel(status);
  return {
    subject: sanitizeSubject(`Your bid kit ${label}`),
    html: wrap(
      "Bid kit update",
      `<p>Your bid kit for <strong>${escapeHtml(title)}</strong> ${escapeHtml(label)}.</p>
<p>${appLink("/dashboard/bid-kits", "View your bid kits")}</p>`
    ),
  };
}

export function bidKitDeliveredEmail(title: string): EmailTemplate {
  return {
    subject: "Your bid kit is ready",
    html: wrap(
      "Your bid kit is ready",
      `<p>Your bid kit for <strong>${escapeHtml(title)}</strong> is ready in your dashboard.</p>
<p>It includes your compliance checklist, filled templates, and the bid/no-bid worksheet. If the solicitation changes before its due date, reply and we will revise it once.</p>
<p>${appLink("/dashboard/bid-kits", "Open your bid kit")}</p>`
    ),
  };
}

/** Looks up the member's email from the users table, if we have one. */
export async function getUserEmail(userId: string): Promise<string | null> {
  try {
    const db = getDb();
    const rows = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return rows[0]?.email ?? null;
  } catch {
    return null;
  }
}

export function productPurchaseEmail(opts: {
  productName: string;
  amount: string;
  subscription: boolean;
}): EmailTemplate {
  return {
    subject: sanitizeSubject(`Your BidReceipt ${opts.productName} purchase is confirmed`),
    html: wrap(
      "Payment confirmed",
      `<p>Thanks, your <strong>${escapeHtml(opts.productName)}</strong> purchase is confirmed.</p>
<ul>
<li>Amount: ${escapeHtml(opts.amount)}</li>
<li>${opts.subscription ? "This is a monthly subscription that renews until cancelled." : "This is a one-time flat fee. There is no success fee."}</li>
</ul>
<p>Eligibility output is evidence, not a determination, and no award or earnings outcome is guaranteed.</p>`
    ),
  };
}

export type NotificationType =
  | "welcome"
  | "product_purchase"
  | "purchase_confirmation"
  | "checklist_delivery"
  | "bidkit_received"
  | "bidkit_status"
  | "bidkit_delivered";

interface SendArgs {
  to: string;
  userId?: string | null;
  type: NotificationType;
  template: EmailTemplate;
}

/**
 * Sends a transactional email via Resend, or logs it as skipped when no
 * provider is configured. Every attempt is written to notification_log so
 * the admin can see exactly what went out and what is waiting on the
 * provider setup. Never throws: email must not break the request that
 * triggered it.
 */
export async function sendEmail({ to, userId, type, template }: SendArgs): Promise<void> {
  const db = getDb();
  const apiKey = process.env.RESEND_API_KEY;
  const rawFrom = process.env.EMAIL_FROM;
  const from = rawFrom && !rawFrom.includes("<") ? `BidReceipt <${rawFrom}>` : rawFrom;

  async function log(status: "sent" | "skipped" | "failed", error?: string) {
    try {
      await db.insert(notificationLog).values({
        userId: userId ?? null,
        email: to,
        type,
        subject: template.subject,
        status,
        error: error ?? null,
      });
    } catch (err) {
      console.error("notification log write failed", err);
    }
  }

  if (!apiKey || !from) {
    await log("skipped", "RESEND_API_KEY or EMAIL_FROM not configured");
    return;
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to, subject: template.subject, html: template.html }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      await log("failed", `Resend ${res.status}: ${text.slice(0, 300)}`);
      return;
    }
    await log("sent");
  } catch (err) {
    await log("failed", err instanceof Error ? err.message : "send error");
  }
}
