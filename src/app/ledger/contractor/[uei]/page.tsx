import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  cityStateLabel,
  formatMoney,
  getContractor,
  sampleExpiryYear,
  topContractorUeis,
} from "@/lib/ledger";
import { LedgerNote } from "../../note";

/** Pre-render only the top 200 contractors by award count; the rest render on demand. */
export function generateStaticParams() {
  return topContractorUeis(200).map((uei) => ({ uei }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ uei: string }>;
}): Promise<Metadata> {
  const { uei } = await params;
  const contractor = getContractor(uei);
  return {
    title: contractor
      ? `${contractor.name} federal awards | BidReceipt ledger`
      : "Contractor awards | BidReceipt ledger",
    description:
      "Bounded-sample federal awards for this contractor from USAspending public data. BidReceipt is not a government agency and is not affiliated with SAM.gov.",
  };
}

export default async function ContractorPage({
  params,
}: {
  params: Promise<{ uei: string }>;
}) {
  const { uei: rawUei } = await params;
  const uei = rawUei.toUpperCase();
  const contractor = getContractor(uei);
  if (!contractor) notFound();

  // Presentation order only: latest end date first. The summary name, city,
  // and state come from the same latest award in src/lib/ledger.ts.
  const awards = [...contractor.awards].sort((a, b) =>
    (b.endDate ?? "").localeCompare(a.endDate ?? "")
  );
  const expiryYear = sampleExpiryYear();
  const expiring = awards.filter((a) => (a.endDate ?? "").startsWith(String(expiryYear))).length;
  const place = cityStateLabel(contractor.city, contractor.state);

  return (
    <div className="mx-auto max-w-6xl px-4 py-14">
      <p className="text-sm font-semibold text-slate-500">
        <Link href="/ledger" className="hover:text-[#0f3d2e]">Ledger</Link> / Contractor
      </p>
      <h1 className="mt-2 text-3xl font-extrabold text-slate-900 sm:text-4xl">{contractor.name}</h1>
      <p className="mt-3 text-slate-700">
        UEI {uei} - {place} (city and state only)
      </p>
      <p className="mt-4 max-w-3xl leading-relaxed text-slate-700">
        {contractor.awardCount} award{contractor.awardCount === 1 ? "" : "s"} in this
        bounded sample, totaling {formatMoney(contractor.totalAmountUsd)} as reported.{" "}
        {expiring} end in {expiryYear}. This is a sample, not this contractor&apos;s full
        award history, and past awards do not promise future awards to anyone.
      </p>
      <p className="mt-3 text-sm text-slate-600">
        NAICS in sample:{" "}
        {contractor.naicsCodes.map((code, i) => (
          <span key={code}>
            {i > 0 ? ", " : ""}
            <Link href={`/ledger/naics/${code}`} className="font-semibold text-[#0f3d2e] hover:underline">
              {code}
            </Link>
          </span>
        ))}
        <br />
        Agencies in sample: {contractor.agencies.join(", ") || "Not reported"}
      </p>

      <section className="mt-10">
        <h2 className="text-xl font-bold text-slate-900">Awards in sample</h2>
        <div className="mt-4 overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Award</th>
                <th className="px-4 py-3 font-semibold">Agency</th>
                <th className="px-4 py-3 font-semibold">NAICS</th>
                <th className="px-4 py-3 font-semibold">Amount</th>
                <th className="px-4 py-3 font-semibold">Period as reported</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {awards.map((a, i) => (
                <tr key={`${a.awardId || i}-${i}`}>
                  <td className="px-4 py-3">
                    <span className="font-semibold text-slate-900">
                      {a.awardId || "Award ID not reported"}
                    </span>
                    {a.description && (
                      <span className="block max-w-md text-xs text-slate-500">
                        {a.description.slice(0, 180)}
                        {a.description.length > 180 ? "..." : ""}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-700">
                    {a.agency || "Not reported"}
                    {a.subAgency && (
                      <span className="block text-xs text-slate-500">{a.subAgency}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{a.naicsCode || "Not reported"}</td>
                  <td className="px-4 py-3 text-slate-700">{formatMoney(a.amountUsd)}</td>
                  <td className="px-4 py-3 text-slate-700">
                    {a.startDate ?? "?"} to {a.endDate ?? "?"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="mt-8 text-sm text-slate-600">
        Watching a recompete here? Run the{" "}
        <Link href="/checker" className="font-semibold text-[#0f3d2e] hover:underline">
          free eligibility checker
        </Link>{" "}
        before you spend proposal time.
      </p>

      <LedgerNote />
    </div>
  );
}
