import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  awardsForNaics,
  cityStateLabel,
  expiringContracts,
  formatMoney,
  naicsLabel,
  naicsSummary,
  sampleExpiryYear,
  topContractorsForNaics,
} from "@/lib/ledger";
import { LedgerNote } from "../../note";

export function generateStaticParams() {
  return naicsSummary().map((row) => ({ code: row.naicsCode }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ code: string }>;
}): Promise<Metadata> {
  const { code } = await params;
  const label = naicsLabel(code);
  return {
    title: label ? `NAICS ${code} ${label} awards | BidReceipt ledger` : "NAICS awards | BidReceipt ledger",
    description:
      "Bounded-sample federal awards for this NAICS from USAspending public data. BidReceipt is not a government agency and is not affiliated with SAM.gov.",
  };
}

export default async function NaicsPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const label = naicsLabel(code);
  const summary = naicsSummary().find((row) => row.naicsCode === code);
  if (!label || !summary) notFound();

  const awards = awardsForNaics(code, 50);
  const expiryYear = sampleExpiryYear();
  const expiring = expiringContracts({ naics: code, year: expiryYear, limit: 1 }).totalMatching;
  const topContractors = topContractorsForNaics(code, 20);

  return (
    <div className="mx-auto max-w-6xl px-4 py-14">
      <p className="text-sm font-semibold text-slate-500">
        <Link href="/ledger" className="hover:text-[#0f3d2e]">Ledger</Link> / NAICS {code}
      </p>
      <h1 className="mt-2 text-3xl font-extrabold text-slate-900 sm:text-4xl">
        NAICS {code}: {label}
      </h1>
      <p className="mt-4 max-w-3xl leading-relaxed text-slate-700">
        {summary.awardCount} awards in this bounded sample, totaling{" "}
        {formatMoney(summary.totalAmountUsd)} as reported. {expiring} end in {expiryYear},
        which is a recompete watch signal only, not a promise that work will be
        recompeted or that any business will win it.
      </p>

      <section className="mt-10">
        <h2 className="text-xl font-bold text-slate-900">Most frequent recipients in sample</h2>
        <ul className="mt-4 divide-y divide-slate-200 rounded-2xl bg-white ring-1 ring-slate-200">
          {topContractors.map((r) => (
            <li key={r.uei} className="flex items-center justify-between gap-4 px-5 py-3">
              <Link href={`/ledger/contractor/${r.uei}`} className="font-semibold text-[#0f3d2e] hover:underline">
                {r.name}
              </Link>
              <span className="shrink-0 text-sm text-slate-600">
                {r.awardCount} award{r.awardCount === 1 ? "" : "s"} - {formatMoney(r.totalAmountUsd)}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-10">
        <h2 className="text-xl font-bold text-slate-900">Largest awards in sample</h2>
        <div className="mt-4 overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Recipient</th>
                <th className="px-4 py-3 font-semibold">Agency</th>
                <th className="px-4 py-3 font-semibold">Amount</th>
                <th className="px-4 py-3 font-semibold">Period as reported</th>
                <th className="px-4 py-3 font-semibold">City, state</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {awards.map((a, i) => (
                <tr key={`${a.awardId || i}-${i}`}>
                  <td className="px-4 py-3">
                    {a.uei ? (
                      <Link href={`/ledger/contractor/${a.uei}`} className="font-semibold text-[#0f3d2e] hover:underline">
                        {a.recipientName || "Recipient not reported"}
                      </Link>
                    ) : (
                      <span>{a.recipientName || "Recipient not reported"}</span>
                    )}
                    <span className="block text-xs text-slate-500">
                      Award {a.awardId || "not reported"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{a.agency || "Not reported"}</td>
                  <td className="px-4 py-3 text-slate-700">{formatMoney(a.amountUsd)}</td>
                  <td className="px-4 py-3 text-slate-700">
                    {a.startDate ?? "?"} to {a.endDate ?? "?"}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{cityStateLabel(a.city, a.state)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm text-slate-600">
          Showing the {awards.length} largest of {summary.awardCount} sampled awards for
          this NAICS. Absence from this page does not mean a business has no awards.
        </p>
      </section>

      <LedgerNote />
    </div>
  );
}
