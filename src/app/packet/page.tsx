"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ACK_TEXT, ACK_VERSION } from "@/lib/ack";

const SET_ASIDES = [
  "Unknown or not stated",
  "Total small business set-aside",
  "Partial small business set-aside",
  "8(a)",
  "HUBZone",
  "SDVOSB",
  "WOSB or EDWOSB",
  "Unrestricted or full and open",
  "Other",
];

interface FormState {
  companyName: string;
  uei: string;
  solicitation: string;
  naics: string;
  setAsideType: string;
  contactEmail: string;
  notes: string;
  website: string; // honeypot, hidden from real users
}

const EMPTY: FormState = {
  companyName: "",
  uei: "",
  solicitation: "",
  naics: "",
  setAsideType: SET_ASIDES[0],
  contactEmail: "",
  notes: "",
  website: "",
};

export default function PacketPage() {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [referenceId, setReferenceId] = useState<string | null>(null);
  const [intakeStored, setIntakeStored] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutPending, setCheckoutPending] = useState(false);
  const [checkoutSuccess, setCheckoutSuccess] = useState(false);
  // One attempt id per page visit. The server turns it into a Stripe
  // idempotency key, so a double click or retry replays the same
  // checkout session instead of creating a second payable one.
  const [attemptId] = useState(
    () =>
      globalThis.crypto?.randomUUID?.() ??
      `attempt-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setCheckoutSuccess(params.get("checkout") === "success");
    // Returning from checkout: the reference id in the URL binds the
    // intake form below to the order that was just paid for.
    const ref = params.get("referenceId");
    if (ref && /^BR-[0-9A-F]{24}$/.test(ref)) {
      setReferenceId((current) => current ?? ref);
    }
  }, []);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problems: string[] = [];
    if (!form.companyName.trim()) problems.push("Company name is required.");
    if (!form.solicitation.trim()) problems.push("Solicitation number or official URL is required.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail.trim()))
      problems.push("A valid contact email is required.");
    if (form.uei.trim() && !/^[A-Za-z0-9]{12}$/.test(form.uei.trim()))
      problems.push("UEI must be 12 letters or numbers, or left blank.");
    if (form.naics.trim() && !/^\d{6}$/.test(form.naics.trim()))
      problems.push("NAICS must be 6 digits, or left blank.");
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/packet-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          checkoutSuccess && referenceId ? { ...form, referenceId } : form
        ),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.referenceId) {
        throw new Error(
          (data && typeof data.error === "string" && data.error) ||
            "Intake could not be sent. Please try again."
        );
      }
      setReferenceId(data.referenceId);
      setIntakeStored(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function startCheckout() {
    if (!acknowledged) {
      setCheckoutError("Please check the acknowledgment box before continuing to payment.");
      return;
    }
    setCheckoutPending(true);
    setCheckoutError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product: "packet",
          acknowledged: true,
          ackVersion: ACK_VERSION,
          referenceId: intakeStored ? referenceId : undefined,
          attemptId,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.url !== "string") {
        throw new Error(
          (data && typeof data.error === "string" && data.error) ||
            "Checkout could not be started. Please try again."
        );
      }
      if (typeof data.referenceId === "string") setReferenceId(data.referenceId);
      window.location.href = data.url;
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setCheckoutPending(false);
    }
  }

  const inputClass =
    "mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f3d2e] focus:outline-none";
  const labelClass = "block text-sm font-semibold text-slate-900";

  return (
    <div className="mx-auto max-w-4xl px-4 py-14">
      <h1 className="text-3xl font-extrabold text-slate-900 sm:text-4xl">
        Evidence packet intake
      </h1>
      <p className="mt-4 leading-relaxed text-slate-700">
        One solicitation, one flat fee of $499, no success fee. A person reviews the
        official solicitation and public records and delivers a packet with pass, fail,
        or unknown per requirement, cited sources, and a pursue, partner, or pass
        recommendation. Unknown never counts as a pass.
      </p>
      <p className="mt-3 rounded-lg bg-amber-50 p-4 text-sm leading-relaxed text-slate-700 ring-1 ring-amber-200">
        BidReceipt is not a government agency and is not affiliated with SAM.gov.
        SAM.gov registration is free, and free help is available through APEX
        Accelerators. The packet is evidence, not an eligibility determination and not
        legal advice. Never send us your SAM.gov or Login.gov credentials; we will never
        ask for them.
      </p>

      {checkoutSuccess && (
        <p role="status" className="mt-6 rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900 ring-1 ring-emerald-200">
          You are back from checkout. Payment is confirmed by our payment
          provider, not by this page, and confirmation can take a short
          while.{" "}
          {referenceId ? (
            <>
              Your order reference id is <strong>{referenceId}</strong>.{" "}
            </>
          ) : null}
          {intakeStored
            ? "Your intake is already recorded against that reference id."
            : "Send the intake form below now; it will be matched to that reference id automatically."}
        </p>
      )}

      <section className="mt-10">
        <h2 className="text-xl font-bold text-slate-900">What happens next</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-slate-700">
          <li>
            Send this intake form. You get a reference id right away, and an
            order is opened under that reference id.
          </li>
          <li>
            Pay the $499 flat fee below. Checkout carries your reference id,
            so payment binds to this exact solicitation with no matching by
            email or timing.
          </li>
          <li>
            Delivery target is 5 business days after scope and payment are confirmed. If
            your due date is sooner, say so in the notes and we will tell you plainly
            whether we can meet it or should decline.
          </li>
          <li>You receive the packet as a document. The final bid decision stays yours.</li>
        </ol>
        <p className="mt-3 text-sm text-slate-600">
          No payment is collected by this form. Checkout, when enabled, is a
          separate step below, and it uses the same reference id. If intake
          cannot be saved, the form says so plainly and hands out no
          reference id; send it again rather than assuming it arrived.
        </p>
      </section>

      {intakeStored && referenceId ? (
        <section className="mt-10 rounded-2xl bg-emerald-50 p-6 ring-1 ring-emerald-200">
          <h2 className="text-xl font-bold text-slate-900">Intake received</h2>
          <p className="mt-2 text-slate-700">
            Your reference id is <strong>{referenceId}</strong>. Keep it for
            follow-up. It is also the order reference for checkout below, so
            payment matches this solicitation. We will reply to the contact
            email you gave to confirm scope and timing.
          </p>
        </section>
      ) : (
        <form onSubmit={submit} className="mt-10 space-y-5" noValidate>
          <div>
            <label htmlFor="companyName" className={labelClass}>Company legal name</label>
            <input id="companyName" className={inputClass} maxLength={160} required
              value={form.companyName} onChange={(e) => set("companyName", e.target.value)} />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="uei" className={labelClass}>UEI (optional)</label>
              <input id="uei" className={inputClass} maxLength={12} autoComplete="off"
                placeholder="12 letters or numbers"
                value={form.uei} onChange={(e) => set("uei", e.target.value)} />
            </div>
            <div>
              <label htmlFor="naics" className={labelClass}>Solicitation NAICS (optional)</label>
              <input id="naics" className={inputClass} maxLength={6} inputMode="numeric"
                placeholder="6 digits"
                value={form.naics} onChange={(e) => set("naics", e.target.value)} />
            </div>
          </div>
          <div>
            <label htmlFor="solicitation" className={labelClass}>
              Solicitation number and/or official URL
            </label>
            <input id="solicitation" className={inputClass} maxLength={500} required
              placeholder="For example the SAM.gov notice id or link"
              value={form.solicitation} onChange={(e) => set("solicitation", e.target.value)} />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="setAsideType" className={labelClass}>Set-aside type</label>
              <select id="setAsideType" className={inputClass}
                value={form.setAsideType} onChange={(e) => set("setAsideType", e.target.value)}>
                {SET_ASIDES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="contactEmail" className={labelClass}>Contact email</label>
              <input id="contactEmail" type="email" className={inputClass} maxLength={254} required
                value={form.contactEmail} onChange={(e) => set("contactEmail", e.target.value)} />
            </div>
          </div>
          <div>
            <label htmlFor="notes" className={labelClass}>Notes (optional)</label>
            <textarea id="notes" className={inputClass} rows={5} maxLength={2000}
              placeholder="Due date and timezone, certifications claimed, and the specific questions you want answered. Do not paste credentials."
              value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </div>
          {/* Honeypot: hidden from people, tempting to bots. */}
          <div aria-hidden="true" className="hidden">
            <label htmlFor="website">Website</label>
            <input id="website" tabIndex={-1} autoComplete="off"
              value={form.website} onChange={(e) => set("website", e.target.value)} />
          </div>
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">
              {error}
            </p>
          )}
          <button type="submit" disabled={submitting}
            className="rounded-lg bg-[#0f3d2e] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0c3125] disabled:cursor-wait disabled:opacity-60">
            {submitting ? "Sending intake..." : "Send packet intake"}
          </button>
        </form>
      )}

      <section className="mt-12 rounded-2xl bg-slate-50 p-6 ring-1 ring-slate-200">
        <h2 className="text-xl font-bold text-slate-900">Pay the $499 flat fee</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">
          Payment is a one-time flat fee with no success fee. Checkout runs in Stripe
          test mode during setup; if checkout is not enabled yet, the button will say so
          plainly and no payment will be taken. Send the intake form first so
          checkout carries your reference id; if you pay first, keep the
          reference id from the return page and send intake right after.
        </p>
        <label className="mt-4 flex cursor-pointer items-start gap-3">
          <input type="checkbox" checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-1 h-5 w-5 shrink-0 accent-[#0f3d2e]" />
          <span className="text-sm leading-relaxed text-slate-700">
            <strong className="text-slate-900">Before you pay, please confirm: </strong>
            {ACK_TEXT}
          </span>
        </label>
        {checkoutError && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">
            {checkoutError}
          </p>
        )}
        <button type="button" onClick={startCheckout} disabled={checkoutPending || checkoutSuccess}
          className="mt-4 rounded-lg bg-[#0f3d2e] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0c3125] disabled:cursor-wait disabled:opacity-60">
          {checkoutSuccess
            ? "Checkout already started for this order"
            : checkoutPending
              ? "Starting checkout..."
              : intakeStored && referenceId
                ? `Continue to checkout for ${referenceId}`
                : "Continue to checkout"}
        </button>
        <p className="mt-4 text-sm text-slate-600">
          Prefer the free route first? Run the{" "}
          <Link href="/checker" className="font-semibold text-[#0f3d2e] hover:underline">free checker</Link>{" "}
          or browse the{" "}
          <Link href="/ledger" className="font-semibold text-[#0f3d2e] hover:underline">free ledger</Link>.
        </p>
      </section>
    </div>
  );
}
