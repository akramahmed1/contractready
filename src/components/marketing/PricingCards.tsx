"use client";

import Link from "next/link";
import { useState } from "react";
import { PRODUCTS, type ProductId } from "@/lib/tiers";
import { ACK_TEXT, ACK_VERSION } from "@/lib/ack";

const PRODUCT_FEATURES: Record<ProductId, string[]> = {
  packet: [
    "One solicitation, reviewed by a person (concierge)",
    "Pass, fail, or unknown per requirement, with quoted solicitation text",
    "Cited sources for size, registration, certification, and exclusion checks",
    "Incumbent and award receipts from public data, with sample limits stated",
    "Pursue, partner, or pass recommendation with reasons",
    "Unknown is never rounded up to a pass",
    "Flat fee only. No success fee, ever",
  ],
  monitoring: [
    "Registration expiry watch",
    "Recompete signals for contracts ending in your NAICS",
    "New award alerts by NAICS and agency",
    "Monthly subscription, cancel any time",
    "Flat fee only. No success fee, ever",
  ],
};

export default function PricingCards() {
  const [pending, setPending] = useState<ProductId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);

  async function startCheckout(product: ProductId) {
    if (!acknowledged) {
      setError("Please check the acknowledgment box before continuing to payment.");
      return;
    }
    setPending(product);
    setError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product, acknowledged: true, ackVersion: ACK_VERSION }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || typeof data.url !== "string") {
        throw new Error(
          (data && typeof data.error === "string" && data.error) ||
            "Checkout could not be started. Please try again."
        );
      }
      window.location.href = data.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
      setPending(null);
    }
  }

  return (
    <div>
      <div className="grid gap-6 md:grid-cols-3">
        {/* Free */}
        <div className="flex flex-col rounded-2xl bg-white p-6 ring-1 ring-slate-200">
          <p className="text-sm font-semibold uppercase tracking-wide text-slate-500">Free</p>
          <h3 className="mt-1 text-xl font-bold text-slate-900">Ledger and checker</h3>
          <p className="mt-2 text-sm text-slate-600">
            Public award evidence and an eligibility evidence checker, before you spend
            anything.
          </p>
          <p className="mt-4 text-3xl font-extrabold text-slate-900">$0</p>
          <ul className="mt-4 flex-1 space-y-2 text-sm text-slate-700">
            <li>Federal award ledger by NAICS and contractor (bounded sample, labeled)</li>
            <li>Eligibility checker: pass, fail, or unknown per check</li>
            <li>Contracts ending in 2027, as a recompete watch signal</li>
            <li>Links to the free official path at SAM.gov and APEX Accelerators</li>
          </ul>
          <div className="mt-6 flex flex-col gap-2">
            <Link
              href="/ledger"
              className="rounded-lg bg-white px-4 py-2.5 text-center text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
            >
              Browse the free ledger
            </Link>
            <Link
              href="/checker"
              className="rounded-lg bg-white px-4 py-2.5 text-center text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
            >
              Run the free checker
            </Link>
          </div>
        </div>

        {/* Paid products */}
        {(Object.keys(PRODUCTS) as ProductId[]).map((id) => {
          const def = PRODUCTS[id];
          return (
            <div
              key={def.id}
              className="flex flex-col rounded-2xl bg-white p-6 ring-1 ring-slate-200"
            >
              <p className="text-sm font-semibold uppercase tracking-wide text-[#0f3d2e]">
                {def.mode === "subscription" ? "Monthly subscription" : "One-time, concierge"}
              </p>
              <h3 className="mt-1 text-xl font-bold text-slate-900">{def.name}</h3>
              <p className="mt-2 text-sm text-slate-600">{def.bestFor}</p>
              <p className="mt-4 text-3xl font-extrabold text-slate-900">
                {def.id === "packet" ? "$499" : "$79"}
                <span className="ml-1 text-sm font-medium text-slate-500">
                  {def.id === "packet" ? "one-time flat fee" : "per month"}
                </span>
              </p>
              <ul className="mt-4 flex-1 space-y-2 text-sm text-slate-700">
                {PRODUCT_FEATURES[def.id].map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <span aria-hidden="true" className="mt-0.5 text-[#0f3d2e]">
                      ✓
                    </span>
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => startCheckout(def.id)}
                disabled={pending !== null}
                className="mt-6 rounded-lg bg-[#0f3d2e] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0c3125] disabled:cursor-wait disabled:opacity-60"
              >
                {pending === def.id ? "Starting checkout..." : def.cta}
              </button>
              {def.id === "packet" && (
                <Link
                  href="/packet"
                  className="mt-2 rounded-lg bg-white px-4 py-2.5 text-center text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
                >
                  Tell us about the solicitation first
                </Link>
              )}
            </div>
          );
        })}
      </div>

      {error && (
        <div
          role="alert"
          className="mx-auto mt-6 max-w-2xl rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200"
        >
          {error}
        </div>
      )}

      <div className="mx-auto mt-8 max-w-2xl rounded-xl bg-amber-50 p-5 ring-1 ring-amber-200">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-1 h-5 w-5 shrink-0 accent-[#0f3d2e]"
            aria-describedby="ack-text"
          />
          <span id="ack-text" className="text-sm leading-relaxed text-slate-700">
            <strong className="text-slate-900">Before you pay, please confirm: </strong>
            {ACK_TEXT}
          </span>
        </label>
      </div>

      <p className="mt-6 text-center text-xs text-slate-500">
        Flat fees only, no success fees. The packet is one-time; monitoring renews monthly
        until cancelled. SAM.gov registration is free.
      </p>
    </div>
  );
}
