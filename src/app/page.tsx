import Link from "next/link";
import type { Metadata } from "next";
import { logEvent } from "@/lib/analytics";

export const metadata: Metadata = {
  title: "BidReceipt | Every bid decision comes with receipts",
  description:
    "Free federal award ledger and eligibility evidence checker, plus a $499 flat-fee evidence packet per solicitation and $79 per month monitoring. BidReceipt is not a government agency and is not affiliated with SAM.gov. SAM.gov registration is free.",
};

const tierTeasers = [
  {
    name: "Free ledger and checker",
    price: "$0",
    line: "Bounded-sample federal award ledger by NAICS and contractor, plus an eligibility evidence checker where unknown never passes.",
    cta: "Browse the ledger",
    href: "/ledger",
  },
  {
    name: "Evidence Packet",
    price: "$499",
    line: "One solicitation, concierge reviewed: pass, fail, or unknown per requirement with cited sources. One-time flat fee, no success fee.",
    cta: "Start packet intake",
    href: "/packet",
  },
  {
    name: "Monitoring",
    price: "$79/mo",
    line: "Registration expiry, recompete signals, and new award alerts by NAICS and agency, watched monthly.",
    cta: "See pricing",
    href: "/pricing",
  },
];

const stats = [
  {
    value: "$793B",
    label: "Federal contract obligations, FY2025",
    source: "GAO Snapshot of Government-Wide Contracting, FY2025",
    sourceUrl:
      "https://www.gao.gov/blog/snapshot-government-wide-contracting-fy-2025-interactive-dashboard",
  },
  {
    value: "$183.5B",
    label: "Prime contracts awarded to small businesses, FY2024",
    source: "SBA FY2024 Small Business Procurement Scorecard",
    sourceUrl:
      "https://legacy.sba.gov/sites/default/files/2025-07/FY24%20Scorecard%20-%20Small%20Business%20Factsheet%20-%20v1%20-%20508.pdf",
  },
  {
    value: "$94B",
    label: "Small-business subcontracts, FY2025 (approx.)",
    source:
      "Derived from SBA FY2025 scorecard: about $273B combined prime and subcontracts minus $179B prime",
    sourceUrl:
      "https://legacy.sba.gov/article/2026/06/25/sba-releases-fy25-scorecard-small-business-contracting",
  },
  {
    value: "674,000+",
    label: "Active SAM.gov entity registrations (GSA, June 2023)",
    source: "GSA SAM.gov by the Numbers",
    sourceUrl: "https://www.gsa.gov/system/files/SAMgov%20by%20the%20Numbers.pdf",
  },
];

const trustItems = [
  {
    title: "We never touch your credentials",
    body: "You create and control your own Login.gov and SAM.gov accounts. We never ask for, store, or use your passwords.",
  },
  {
    title: "We never promise wins",
    body: "No one can guarantee a registration approval, a compliant bid, or a contract award. We will not pretend otherwise.",
  },
  {
    title: "We never submit anything for you",
    body: "You make every certification, pricing decision, and submission yourself. The official solicitation always controls.",
  },
  {
    title: "Written guidance only",
    body: "All support is delivered through the member portal. No phone calls, no SMS, no surprises.",
  },
  {
    title: "Registration itself is always free",
    body: "SAM.gov does not charge a fee. You pay us only for training, tools, templates, and guidance.",
  },
];

export default function HomePage() {
  // First-party page view, no cookies. Fire-and-forget.
  logEvent("homepage_view", "/", null);
  return (
    <div>
      {/* Hero */}
      <section className="bg-[#0f3d2e] text-white">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
          <p className="text-sm font-semibold uppercase tracking-widest text-[#c8a24a]">
            Honest government contracting guidance
          </p>
          <h1 className="mt-4 max-w-3xl text-4xl font-extrabold leading-tight sm:text-5xl">
            Every bid decision comes with receipts.
          </h1>
          <p className="mt-5 max-w-2xl text-lg text-slate-200">
            SAM.gov registration is free, and free help is available through APEX
            Accelerators. BidReceipt sells evidence: a free award ledger and checker,
            a flat-fee evidence packet per solicitation, and monthly monitoring.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/ledger"
              className="rounded-lg bg-[#c8a24a] px-6 py-3 text-center text-sm font-bold text-[#0f3d2e] hover:bg-[#b8913f]"
            >
              Browse the free ledger
            </Link>
            <Link
              href="/pricing"
              className="rounded-lg px-6 py-3 text-center text-sm font-semibold text-white ring-1 ring-white/60 hover:bg-white/10"
            >
              See pricing
            </Link>
          </div>
        </div>
      </section>

      {/* Honesty wedge */}
      <section className="bg-slate-50">
        <div className="mx-auto max-w-6xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            Two ways to get registered. We will show you both.
          </h2>
          <p className="mt-3 max-w-3xl text-slate-600">
            Most companies in this industry hide the free path so they can sell you the
            paid one. We do the opposite: here is exactly what the free path looks like,
            and here is what you get if you pay us instead.
          </p>
          <div className="mt-8 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl bg-white p-6 ring-1 ring-slate-200">
              <p className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                The free path
              </p>
              <h3 className="mt-1 text-xl font-bold text-slate-900">Do it yourself</h3>
              <ul className="mt-4 space-y-2 text-sm text-slate-700">
                <li>Register directly at SAM.gov at no cost</li>
                <li>Use our free preparation checklist to gather documents and info</li>
                <li>Follow the official government instructions step by step</li>
                <li>No account with us, no payment, no guidance</li>
              </ul>
              <Link
                href="/free-checklist"
                className="mt-6 inline-block rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
              >
                Get the free checklist
              </Link>
            </div>
            <div className="rounded-2xl bg-white p-6 ring-2 ring-[#0f3d2e]">
              <p className="text-sm font-semibold uppercase tracking-wide text-[#0f3d2e]">
                The guided path
              </p>
              <h3 className="mt-1 text-xl font-bold text-slate-900">Do it with a guide</h3>
              <ul className="mt-4 space-y-2 text-sm text-slate-700">
                <li>Step-by-step SAM.gov registration training, written and video</li>
                <li>NAICS code guidance and a rejection-prevention guide</li>
                <li>Bid Kits that break live solicitations into checklists</li>
                <li>Written guidance through the member portal</li>
              </ul>
              <Link
                href="/pricing"
                className="mt-6 inline-block rounded-lg bg-[#0f3d2e] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0c3125]"
              >
                See plans and pricing
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section>
        <div className="mx-auto max-w-6xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">How it works</h2>
          <p className="mt-3 max-w-3xl text-slate-600">
            Three stages, in order. Most of the waiting is the government&apos;s review
            time, not ours.
          </p>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            <div className="rounded-2xl bg-slate-50 p-6 ring-1 ring-slate-200">
              <p className="text-sm font-extrabold text-[#0f3d2e]">Step 1</p>
              <h3 className="mt-1 text-lg font-bold text-slate-900">Get registered</h3>
              <p className="mt-2 text-sm text-slate-600">
                Complete your free SAM.gov registration with our walkthrough. Government
                review typically takes 10 to 12 business days. You control your accounts
                and submit everything yourself.
              </p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-6 ring-1 ring-slate-200">
              <p className="text-sm font-extrabold text-[#0f3d2e]">Step 2</p>
              <h3 className="mt-1 text-lg font-bold text-slate-900">Find bids</h3>
              <p className="mt-2 text-sm text-slate-600">
                Learn to search federal, state, local, and subcontract opportunities that
                fit your business, set up saved searches, and spot opportunities early.
              </p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-6 ring-1 ring-slate-200">
              <p className="text-sm font-extrabold text-[#0f3d2e]">Step 3</p>
              <h3 className="mt-1 text-lg font-bold text-slate-900">
                Submit with confidence
              </h3>
              <p className="mt-2 text-sm text-slate-600">
                Use a Bid Kit to turn one live solicitation into checklists: eligibility,
                documents, deadlines, and a final self-check before you submit.
              </p>
            </div>
          </div>
          <Link
            href="/how-it-works"
            className="mt-6 inline-block text-sm font-semibold text-[#0f3d2e] hover:underline"
          >
            See the full journey
          </Link>
        </div>
      </section>

      {/* Tier teasers */}
      <section className="bg-slate-50">
        <div className="mx-auto max-w-6xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            Start free, pay for evidence
          </h2>
          <p className="mt-3 max-w-3xl text-slate-600">
            The packet is a one-time flat fee. Monitoring is monthly and renews until
            cancelled. No success fees, ever.
          </p>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {tierTeasers.map((tier) => (
              <Link
                key={tier.name}
                href={tier.href}
                className="group rounded-2xl bg-white p-6 ring-1 ring-slate-200 transition hover:ring-[#0f3d2e]"
              >
                <div className="flex items-baseline justify-between">
                  <h3 className="text-lg font-bold text-slate-900">{tier.name}</h3>
                  <p className="text-lg font-extrabold text-[#0f3d2e]">{tier.price}</p>
                </div>
                <p className="mt-2 text-sm text-slate-600">{tier.line}</p>
                <p className="mt-4 text-sm font-semibold text-[#0f3d2e] group-hover:underline">
                  {tier.cta} →
                </p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Stats band */}
      <section className="bg-[#0f3d2e] text-white">
        <div className="mx-auto max-w-6xl px-4 py-14">
          <h2 className="text-2xl font-bold sm:text-3xl">The market is real</h2>
          <p className="mt-3 max-w-3xl text-slate-200">
            These numbers describe the size of the government contracting market. They
            do not describe what any business will win.
          </p>
          <div className="mt-8 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label}>
                <p className="text-4xl font-extrabold text-[#c8a24a]">{stat.value}</p>
                <p className="mt-2 text-sm text-slate-200">{stat.label}</p>
                <p className="mt-1 text-xs text-slate-400">
                  Source:{" "}
                  <a
                    href={stat.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-slate-200"
                  >
                    {stat.source}
                  </a>
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Trust section */}
      <section>
        <div className="mx-auto max-w-6xl px-4 py-14">
          <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            Our boundaries are our features
          </h2>
          <p className="mt-3 max-w-3xl text-slate-600">
            No testimonials, no cherry-picked success stories. Here is what we can say
            that actually matters: the things we will never do.
          </p>
          <div className="mt-8 grid gap-6 md:grid-cols-2">
            {trustItems.map((item) => (
              <div key={item.title} className="rounded-2xl bg-slate-50 p-6 ring-1 ring-slate-200">
                <h3 className="text-lg font-bold text-slate-900">{item.title}</h3>
                <p className="mt-2 text-sm text-slate-600">{item.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-sm text-slate-600">
            BidReceipt is an independent private service. We are not a government
            agency and are not affiliated with SAM.gov or any government agency.
            Eligibility output is evidence, not a determination. Flat fees only, no
            success fees, and no guarantee of registration, eligibility, award,
            earnings, or business results.
          </p>
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-slate-50">
        <div className="mx-auto max-w-3xl px-4 py-16 text-center">
          <h2 className="text-3xl font-extrabold text-slate-900">
            Start free. Pay only for evidence.
          </h2>
          <p className="mt-4 text-slate-600">
            The ledger and checker are free. The packet and monitoring add human
            review and monthly watching. Same honest rules either way.
          </p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Link
              href="/free-checklist"
              className="rounded-lg bg-[#0f3d2e] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0c3125]"
            >
              Get the free checklist
            </Link>
            <Link
              href="/pricing"
              className="rounded-lg bg-white px-6 py-3 text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
            >
              See pricing
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
