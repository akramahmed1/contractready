"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  aggregateVerdict,
  BIDRECEIPT_DISCLAIMER,
  ELIGIBILITY_DISCLAIMER,
  FREE_HELP_NOTE,
  type CheckAnswer,
  type Verdict,
} from "@/lib/eligibility";

/**
 * Free eligibility evidence checker. Client-side only: answers are never
 * sent or stored. Verdict aggregation and disclaimer text come from
 * src/lib/eligibility.ts, the single source shared with the MCP tools,
 * so the surfaces cannot drift: any fail gives FAIL ON STATED INPUTS,
 * otherwise any unknown gives INSUFFICIENT EVIDENCE, otherwise the best
 * possible result is NO FAIL ON CHECKED ITEMS. It never declares a
 * business eligible, and unknown never passes.
 *
 * "Not applicable" is offered only where it can truly apply: the
 * set-aside certification check (no set-aside) and the bonding check
 * (none required). SAM registration, UEI, size, exclusions, reps and
 * certs, and attachments always apply, so they have no na option, and
 * the shared aggregator would treat an na there as unknown anyway. An
 * all-na result is insufficient evidence, never a pass.
 */

type Answer = "meets" | "fails" | "unknown" | "na";

const CHECKS: { id: string; label: string; help: string; naApplicable: boolean }[] = [
  {
    id: "sam-active",
    label: "SAM.gov registration is active through the offer due date",
    help: "Check the expiration date shown in your SAM.gov entity record. Registration itself is free.",
    naApplicable: false,
  },
  {
    id: "uei-match",
    label: "The UEI on the offer matches the UEI on the SAM.gov record",
    help: "A mismatch between the offer, the SAM record, and your legal name is a common, avoidable problem.",
    naApplicable: false,
  },
  {
    id: "size-status",
    label: "Size status under the solicitation NAICS is confirmed with evidence",
    help: "Size is measured under the NAICS in the solicitation, with affiliates counted. If you have not run that calculation, choose Unknown.",
    naApplicable: false,
  },
  {
    id: "set-aside-cert",
    label: "Any required set-aside certification is SBA-verified, not only self-attested",
    help: "Choose Not applicable only if the solicitation has no set-aside or certification requirement.",
    naApplicable: true,
  },
  {
    id: "exclusions",
    label: "SAM exclusions have been checked for the entity and its principals",
    help: "If nobody has actually run the exclusions check, choose Unknown.",
    naApplicable: false,
  },
  {
    id: "reps-certs",
    label: "Representations and certifications are current and accurate",
    help: "Stale reps and certs can follow your bid. Answer from the current record, not from memory.",
    naApplicable: false,
  },
  {
    id: "attachments",
    label: "Every mandatory eligibility attachment in the solicitation is identified",
    help: "Look for required forms, letters, and evidence in the solicitation and its amendments.",
    naApplicable: false,
  },
  {
    id: "bonding-license",
    label: "Bonding, license, clearance, or facility requirements are met with evidence",
    help: "Choose Not applicable only if the solicitation requires none of these.",
    naApplicable: true,
  },
];

const OPTIONS: { value: Answer; label: string }[] = [
  { value: "meets", label: "Meets, with evidence" },
  { value: "fails", label: "Does not meet" },
  { value: "unknown", label: "Unknown" },
  { value: "na", label: "Not applicable" },
];

const ANSWER_STATUS: Record<Answer, CheckAnswer> = {
  meets: "pass",
  fails: "fail",
  unknown: "unknown",
  na: "na",
};

/** Presentation only. The verdict itself comes from aggregateVerdict. */
const VERDICT_PRESENTATION: Record<
  Verdict,
  { title: string; body: string; tone: string }
> = {
  FAIL_ON_STATED_INPUTS: {
    title: "FAIL ON STATED INPUTS",
    body: "At least one check does not meet the requirement as you described it. Fix that item, partner, or pass. Do not submit hoping it will be overlooked.",
    tone: "bg-red-50 ring-red-200 text-red-900",
  },
  INSUFFICIENT_EVIDENCE: {
    title: "INSUFFICIENT EVIDENCE",
    body: "One or more checks are unknown, or nothing applicable was checked with evidence. Unknown never counts as a pass, so this checker cannot clear you to bid. Close the unknowns with evidence first.",
    tone: "bg-amber-50 ring-amber-200 text-amber-900",
  },
  NO_FAIL_ON_CHECKED_ITEMS: {
    title: "NO FAIL ON CHECKED ITEMS",
    body: "Nothing you checked fails, based only on the answers you gave. This is evidence, not a determination, and it is not a promise that you may bid or that a bid will be accepted. The official solicitation and its amendments control.",
    tone: "bg-emerald-50 ring-emerald-200 text-emerald-900",
  },
};

const ALWAYS_UNCHECKED = [
  "Size calculation with affiliates, in full",
  "Limitations on subcontracting compliance for your teaming plan",
  "The contracting officer responsibility determination",
  "Solicitation-specific clauses, amendments, and attachments you have not read",
];

export default function CheckerPage() {
  const [answers, setAnswers] = useState<Record<string, Answer>>(
    () => Object.fromEntries(CHECKS.map((c) => [c.id, "unknown" as Answer]))
  );
  const [copied, setCopied] = useState(false);

  const aggregation = useMemo(
    () =>
      aggregateVerdict(
        CHECKS.map((c) => ({
          id: c.id,
          status: ANSWER_STATUS[answers[c.id]],
          naApplicable: c.naApplicable,
        }))
      ),
    [answers]
  );

  const verdict = VERDICT_PRESENTATION[aggregation.verdict];

  const receipt = useMemo(() => {
    const lines = CHECKS.map((c) => {
      const label = OPTIONS.find((o) => o.value === answers[c.id])?.label ?? answers[c.id];
      return `- ${c.label}: ${label}`;
    });
    return [
      "BidReceipt eligibility evidence checker receipt",
      `Verdict: ${verdict.title}`,
      ...lines,
      "Always unchecked here: " + ALWAYS_UNCHECKED.join("; ") + ".",
      "Evidence, not a determination. Unknown never counts as a pass.",
      ELIGIBILITY_DISCLAIMER,
      BIDRECEIPT_DISCLAIMER,
      FREE_HELP_NOTE,
    ].join("\n");
  }, [answers, verdict.title]);

  async function copyReceipt() {
    try {
      await navigator.clipboard.writeText(receipt);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-14">
      <h1 className="text-3xl font-extrabold text-slate-900 sm:text-4xl">
        Eligibility evidence checker
      </h1>
      <p className="mt-4 leading-relaxed text-slate-700">
        Eight checks, answered from evidence. Every item starts at Unknown, because
        unknown never passes. Your answers stay in your browser and are never sent or
        stored.
      </p>
      <p className="mt-3 rounded-lg bg-amber-50 p-4 text-sm leading-relaxed text-slate-700 ring-1 ring-amber-200">
        {BIDRECEIPT_DISCLAIMER} {ELIGIBILITY_DISCLAIMER} {FREE_HELP_NOTE}
      </p>

      <div className="mt-10 space-y-6">
        {CHECKS.map((check, i) => (
          <fieldset key={check.id} className="rounded-2xl bg-white p-5 ring-1 ring-slate-200">
            <legend className="px-1 text-base font-bold text-slate-900">
              {i + 1}. {check.label}
            </legend>
            <p className="mt-1 text-sm text-slate-600">{check.help}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {OPTIONS.filter((option) => option.value !== "na" || check.naApplicable).map((option) => {
                const selected = answers[check.id] === option.value;
                return (
                  <label
                    key={option.value}
                    className={
                      "cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold ring-1 " +
                      (selected
                        ? "bg-[#0f3d2e] text-white ring-[#0f3d2e]"
                        : "bg-white text-slate-700 ring-slate-300 hover:bg-slate-50")
                    }
                  >
                    <input
                      type="radio"
                      name={check.id}
                      value={option.value}
                      checked={selected}
                      onChange={() => setAnswers((a) => ({ ...a, [check.id]: option.value }))}
                      className="sr-only"
                    />
                    {option.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>

      <section aria-live="polite" className={`mt-10 rounded-2xl p-6 ring-1 ${verdict.tone}`}>
        <h2 className="text-2xl font-extrabold">{verdict.title}</h2>
        <p className="mt-2 leading-relaxed">{verdict.body}</p>
        <h3 className="mt-5 font-bold">Always unchecked by this checker</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
          {ALWAYS_UNCHECKED.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={copyReceipt}
            className="rounded-lg bg-[#0f3d2e] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0c3125]"
          >
            {copied ? "Receipt copied" : "Copy receipt"}
          </button>
          <Link
            href="/packet"
            className="rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
          >
            Close the unknowns with an evidence packet
          </Link>
          <Link
            href="/ledger"
            className="rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-[#0f3d2e] ring-1 ring-[#0f3d2e] hover:bg-slate-50"
          >
            Browse the free ledger
          </Link>
        </div>
        <pre className="mt-6 overflow-x-auto whitespace-pre-wrap rounded-lg bg-white/70 p-4 text-xs text-slate-700 ring-1 ring-slate-200">
          {receipt}
        </pre>
      </section>
    </div>
  );
}
