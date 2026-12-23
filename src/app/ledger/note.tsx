import { sampleMetadata } from "@/lib/ledger";

/**
 * Source and limits footer for ledger pages. Presentation only: every
 * number and statement comes from src/lib/ledger.ts, the single ledger
 * implementation shared with the MCP tools. The award count is derived
 * from the awards array in that module, never a JSON header field.
 */
export function LedgerNote() {
  const data = sampleMetadata();
  return (
    <footer className="mt-12 rounded-lg bg-white p-4 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200">
      <p>
        <strong className="text-slate-800">Source and limits:</strong> {data.source}, as of{" "}
        {data.asOf}. This is a bounded sample of {data.awardCount.toLocaleString("en-US")} awards,
        not the full market. {data.sampleLogic} USAspending data lags, and Department of
        Defense data is delayed about 90 days. Verify at the official source. City and
        state only; no street addresses or points of contact are shown. Certifications are
        not verified here and exclusions are not checked in this ledger.
      </p>
      <p className="mt-2">
        BidReceipt is not a government agency and is not affiliated with SAM.gov. SAM.gov
        registration is free, and free help is available through APEX Accelerators. This
        ledger is evidence, not an eligibility determination, and no award or earnings
        outcome is promised.
      </p>
    </footer>
  );
}
