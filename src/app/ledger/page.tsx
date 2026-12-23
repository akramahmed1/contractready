import Link from "next/link";
import type { Metadata } from "next";
import {
  expiringContracts,
  ledgerStats,
  naicsSummary,
  sampleExpiryYear,
  sampleMetadata,
  searchContractors,
} from "@/lib/ledger";
import { LedgerNote } from "./note";

export const metadata: Metadata = {
  title: "Free federal award ledger | BidReceipt",
  description:
    "Free bounded-sample ledger of federal contract awards by NAICS and contractor, from USAspending public data. BidReceipt is not a government agency and is not affiliated with SAM.gov.",
};

export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const data = sampleMetadata();
  const stats = ledgerStats();
  const { q } = await searchParams;
  const query = (q ?? "").trim().slice(0, 120);
  const expiryYear = sampleExpiryYear();
  const expiring = expiringContracts({ year: expiryYear, limit: 1 }).totalMatching;
  const results = query ? searchContractors(query, 50) : [];

  return (
    <div className="mx-auto max-w-6xl px-4 py-14">
      <h1 className="text-3xl font-extrabold text-slate-900 sm:text-4xl">
        Free federal award ledger
      </h1>
      <p className="mt-4 max-w-3xl leading-relaxed text-slate-700">
        Public award receipts by NAICS and contractor, so you can see who holds work in
        your market and when it ends. This is a bounded sample, not the full market, and
        the limits are stated on every page.
      </p>

      <div className="mt-8 grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl bg-slate-50 p-5 ring-1 ring-slate-200">
          <p className="text-3xl font-extrabold text-[#0f3d2e]">
            {data.awardCount.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-sm text-slate-600">Awards in this bounded sample</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-5 ring-1 ring-slate-200">
          <p className="text-3xl font-extrabold text-[#0f3d2e]">
            {stats.contractors.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-sm text-slate-600">Contractors with a UEI in the sample</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-5 ring-1 ring-slate-200">
          <p className="text-3xl font-extrabold text-[#0f3d2e]">
            {expiring.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Awards ending in {expiryYear}, a recompete watch signal only
          </p>
        </div>
      </div>

      <section className="mt-10">
        <h2 className="text-xl font-bold text-slate-900">Search contractors</h2>
        <form method="get" action="/ledger" className="mt-3 flex max-w-xl gap-2">
          <label htmlFor="q" className="sr-only">Contractor name or UEI</label>
          <input
            id="q"
            name="q"
            defaultValue={query}
            maxLength={120}
            placeholder="Contractor name or 12-character UEI"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f3d2e] focus:outline-none"
          />
          <button
            type="submit"
            className="shrink-0 rounded-lg bg-[#0f3d2e] px-5 py-2 text-sm font-semibold text-white hover:bg-[#0c3125]"
          >
            Search
          </button>
        </form>
        {query && (
          <div className="mt-4">
            {results.length === 0 ? (
              <p className="text-sm text-slate-600">
                No contractor in this bounded sample matches &ldquo;{query}&rdquo;. That
                does not mean the business has no federal awards; it means it is not in
                this sample.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 rounded-2xl bg-white ring-1 ring-slate-200">
                {results.map((r) => (
                  <li key={r.uei} className="flex items-center justify-between gap-4 px-5 py-3">
                    <Link
                      href={`/ledger/contractor/${r.uei}`}
                      className="font-semibold text-[#0f3d2e] hover:underline"
                    >
                      {r.name}
                    </Link>
                    <span className="shrink-0 text-sm text-slate-600">
                      UEI {r.uei} - {r.awardCount} award{r.awardCount === 1 ? "" : "s"} in sample
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section className="mt-10">
        <h2 className="text-xl font-bold text-slate-900">Browse by NAICS</h2>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {naicsSummary().map((row) => (
            <li key={row.naicsCode}>
              <Link
                href={`/ledger/naics/${row.naicsCode}`}
                className="block rounded-2xl bg-white p-5 ring-1 ring-slate-200 hover:ring-[#0f3d2e]"
              >
                <span className="font-extrabold text-[#0f3d2e]">{row.naicsCode}</span>
                <span className="mt-1 block font-semibold text-slate-900">
                  {row.description ?? "NAICS " + row.naicsCode}
                </span>
                <span className="mt-1 block text-sm text-slate-600">
                  {row.awardCount} awards in sample
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <p className="mt-10 text-sm text-slate-600">
        Deciding whether to chase a specific solicitation? Run the{" "}
        <Link href="/checker" className="font-semibold text-[#0f3d2e] hover:underline">
          free eligibility checker
        </Link>{" "}
        or order a{" "}
        <Link href="/packet" className="font-semibold text-[#0f3d2e] hover:underline">
          flat-fee evidence packet
        </Link>
        .
      </p>

      <LedgerNote />
    </div>
  );
}
