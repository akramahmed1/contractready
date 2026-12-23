"use client";

import { useState } from "react";

export default function TemplateViewer({
  templateId,
  title,
  filename,
  markdown,
}: {
  templateId: string;
  title: string;
  filename: string;
  markdown: string;
}) {
  const [copied, setCopied] = useState(false);
  const [draftCopied, setDraftCopied] = useState(false);
  const [inputs, setInputs] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState("");

  function downloadText(text: string, name: string) {
    // Record the download server-side (evidence for refund policy), then
    // generate the file in the browser. A failed log call never blocks the download.
    fetch("/api/templates/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateId }),
    }).catch(() => {});
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function handleCopy(text: string, setDone: (v: boolean) => void) {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    } catch {
      setDone(false);
    }
  }

  async function handleDraft() {
    setDrafting(true);
    setDraftError("");
    try {
      const res = await fetch("/api/templates/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId, inputs }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && typeof data.draft === "string") {
        setDraft(data.draft);
      } else {
        setDraft(null);
        setDraftError(
          (data && typeof data.error === "string" && data.error) ||
            "Could not generate a draft just now. The blank template below still works."
        );
      }
    } catch {
      setDraft(null);
      setDraftError(
        "Could not generate a draft just now. Check your connection, or use the blank template below."
      );
    } finally {
      setDrafting(false);
    }
  }

  const buttonPrimary =
    "rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60";
  const buttonSecondary =
    "rounded-lg border border-emerald-900 px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50";

  return (
    <div>
      <div className="flex flex-wrap gap-3">
        <button onClick={() => handleCopy(markdown, setCopied)} className={buttonPrimary}>
          {copied ? "Copied" : "Copy to clipboard"}
        </button>
        <button onClick={() => downloadText(markdown, filename)} className={buttonSecondary}>
          Download .md
        </button>
      </div>

      <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
        <h2 className="text-base font-bold text-slate-900">
          Draft this template from your profile
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Optional. We draft a filled copy from your saved opportunity profile
          plus any details you add here. The result is a draft for your review:
          it never certifies eligibility, certifications, or past performance,
          and blanks stay blank where facts are missing. The blank template
          below always works on its own.
        </p>
        <label
          htmlFor={`draft-inputs-${templateId}`}
          className="mt-4 block text-sm font-semibold text-slate-800"
        >
          Details to include (optional)
        </label>
        <textarea
          id={`draft-inputs-${templateId}`}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none"
          rows={4}
          maxLength={4000}
          value={inputs}
          onChange={(e) => setInputs(e.target.value)}
          placeholder="Only facts you can verify, for example contact details, staff, equipment, or contract history you want recorded."
        />
        <button onClick={handleDraft} disabled={drafting} className={`${buttonPrimary} mt-3`}>
          {drafting ? "Drafting..." : "Generate draft"}
        </button>
        {draftError && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200">
            {draftError}
          </p>
        )}
        {draft && (
          <div className="mt-4">
            <p className="text-sm font-bold text-amber-900">
              DRAFT - review every line before use
            </p>
            <div className="mt-2 flex flex-wrap gap-3">
              <button onClick={() => handleCopy(draft, setDraftCopied)} className={buttonPrimary}>
                {draftCopied ? "Copied" : "Copy draft"}
              </button>
              <button
                onClick={() => downloadText(draft, `draft-${filename}`)}
                className={buttonSecondary}
              >
                Download draft .md
              </button>
            </div>
            <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-xl border border-amber-200 bg-white p-6 font-mono text-sm leading-relaxed text-slate-800 shadow-sm">
              {draft}
            </pre>
          </div>
        )}
      </div>

      <h2 className="mt-6 text-xl font-bold text-slate-900">{title}</h2>
      <p className="mt-1 text-sm text-slate-600">
        Fill in the blanks, then save or print your completed copy.
      </p>
      <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-white p-6 font-mono text-sm leading-relaxed text-slate-800 shadow-sm">
        {markdown}
      </pre>
    </div>
  );
}
