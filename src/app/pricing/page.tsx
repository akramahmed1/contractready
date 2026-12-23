import Link from "next/link";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import PricingCards from "@/components/marketing/PricingCards";
import { ACK_TEXT } from "@/lib/ack";
import { logEvent } from "@/lib/analytics";

export const metadata: Metadata = {
  title: "Pricing | BidReceipt",
  description:
    "Free federal award ledger and eligibility checker. Evidence packet $499 one-time flat fee per solicitation. Monitoring $79 per month. BidReceipt is not a government agency and is not affiliated with SAM.gov. SAM.gov registration is free.",
};

const packetIncludes = [
  "Requirement receipts: pass, fail, or unknown, with quoted solicitation text",
  "Cited sources for size standard, SAM registration, certifications, and exclusions",
  "Incumbent, award history, and recompete receipts from public data, with limits stated",
  "Risks, fix-first list, and questions you can send the contracting officer",
  "A pursue, partner, or pass recommendation with reasons",
];

const packetExcludes = [
  "Proposal writing or review, legal advice, or accounting advice",
  "Certification, representation before an agency, or bid submission on your behalf",
  "An eligibility determination. The packet is evidence, not a determination",
  "Any promise about registration, eligibility, award, earnings, or revenue",
];

const boundaries = [
  "Paying for SAM.gov registration, which is free on the official website",
  "Accessing, requesting, storing, or using your login credentials",
  "Creating or controlling your Login.gov or SAM.gov account",
  "Completing attestations or certifications on your behalf",
  "Writing, rewriting, or reviewing a proposal",
  "Submitting a registration, bid, quote, proposal, or certification",
  "Success fees or a percentage of any award. Flat fees only",
  "Legal, tax, accounting, or financial advice",
  "A guarantee of registration, eligibility, responsiveness, award, earnings, or profit",
];

export default async function PricingPage() {
  const { userId } = await auth();
  logEvent("pricing_view", "/pricing", userId);

  return (
    <div>
      <section className="bg-[#0f3d2e] text-white">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:py-20">
          <h1 className="max-w-3xl text-4xl font-extrabold leading-tight sm:text-5xl">
            Every bid decision comes with receipts
          </h1>
          <p className="mt-5 max-w-2xl text-lg text-slate-200">
            The ledger and checker are free. The evidence packet is a $499 one-time flat
            fee per solicitation. Monitoring is $79 per month. No success fees, ever.
          </p>
          <p className="mt-4 max-w-2xl text-slate-200">
            SAM.gov registration is free, and free help is available through APEX
            Accelerators. We will point you there for registration and certification
            basics instead of charging for them.
          </p>
          <p className="mt-6 max-w-3xl rounded-lg bg-white/10 p-4 text-sm leading-relaxed text-slate-200">
            <strong className="text-white">Important:</strong> BidReceipt is an
            independent private service. We are not a government agency, are not
            affiliated with SAM.gov, and cannot guarantee registration approval, bid
            acceptance, contract awards, earnings, or business results. Eligibility
            output is evidence, not a determination, and unknown never counts as a pass.
          </p>
        </div>
      </section>

      <section className="bg-slate-50">
        <div className="mx-auto max-w-6xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">Choose where to start</h2>
          <p className="mt-2 text-slate-600">
            Start free. Pay only for a packet on a specific solicitation, or for monthly
            monitoring.
          </p>
          <div className="mt-8">
            <PricingCards />
          </div>
          <p className="mt-6 text-sm text-slate-600">
            Already bought a legacy BidReceipt plan? Your existing access is unchanged.
            The products above are the current offer for new purchases.
          </p>
        </div>
      </section>

      <section id="what-is-a-packet" className="scroll-mt-20">
        <div className="mx-auto max-w-4xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            What is in an evidence packet?
          </h2>
          <p className="mt-4 leading-relaxed text-slate-700">
            A packet is a concierge evidence file for one solicitation, prepared by a
            person and delivered as a document you can hand to a partner, lender, or
            prime. It includes:
          </p>
          <ul className="mt-4 space-y-2 text-slate-700">
            {packetIncludes.map((item) => (
              <li key={item} className="flex gap-2">
                <span aria-hidden="true" className="mt-0.5 text-[#0f3d2e]">✓</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <div className="mt-6 rounded-xl bg-amber-50 p-5 ring-1 ring-amber-200">
            <p className="font-semibold text-slate-900">A packet does not include:</p>
            <ul className="mt-2 space-y-2 text-sm text-slate-700">
              {packetExcludes.map((item) => (
                <li key={item} className="flex gap-2">
                  <span aria-hidden="true" className="mt-0.5 text-amber-700">✕</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="mt-6 leading-relaxed text-slate-700">
            You remain responsible for reading the complete official solicitation,
            amendments, attachments, and agency instructions before submitting.{" "}
            <Link href="/packet" className="font-semibold text-[#0f3d2e] hover:underline">
              Start a packet intake request
            </Link>
            .
          </p>
        </div>
      </section>

      <section className="bg-slate-50">
        <div className="mx-auto max-w-4xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            Clear boundaries on every product
          </h2>
          <p className="mt-4 leading-relaxed text-slate-700">
            To protect customers and keep expectations honest, no product includes:
          </p>
          <ul className="mt-4 space-y-2 text-slate-700">
            {boundaries.map((item) => (
              <li key={item} className="flex gap-2">
                <span aria-hidden="true" className="mt-0.5 text-slate-400">✕</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section>
        <div className="mx-auto max-w-4xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            What you confirm at checkout
          </h2>
          <p className="mt-4 leading-relaxed text-slate-700">
            Before payment, you will be required to confirm the following statement.
            This page shows the exact text so there are no surprises.
          </p>
          <blockquote className="mt-6 rounded-xl bg-slate-50 p-6 text-slate-800 ring-1 ring-slate-200">
            <p className="leading-relaxed">&ldquo;{ACK_TEXT}&rdquo;</p>
          </blockquote>
          <p className="mt-6 text-sm text-slate-600">
            Refunds are handled under the{" "}
            <Link href="/legal/refunds" className="font-semibold text-[#0f3d2e] hover:underline">
              refund policy
            </Link>
            . Questions first? Read the{" "}
            <Link href="/faq" className="font-semibold text-[#0f3d2e] hover:underline">
              FAQ
            </Link>
            .
          </p>
        </div>
      </section>

      <section className="bg-slate-50">
        <div className="mx-auto max-w-4xl px-4 py-10">
          <div className="rounded-lg bg-white p-4 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200">
            <p>
              <strong className="text-slate-800">Disclosure:</strong> SAM.gov is an
              official website of the United States government and is free to use.
              BidReceipt is an independent private service, not a government agency and
              not affiliated with SAM.gov. Free help is available through APEX
              Accelerators. Fees are flat fees only, with no success fees. No outcome is
              guaranteed.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
