import Link from "next/link";
import { auth } from "@clerk/nextjs/server";

export default async function Footer() {
  const { userId } = await auth();
  const signedIn = Boolean(userId);
  return (
    <footer className="border-t border-slate-200 bg-slate-50">
      <div className="mx-auto max-w-6xl px-4 py-10">
        <div className="grid gap-8 md:grid-cols-4">
          <div>
            <p className="text-lg font-extrabold text-[#0f3d2e]">BidReceipt</p>
            <p className="mt-2 text-sm text-slate-600">Every bid decision comes with receipts.</p>
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-900">Product</p>
            <ul className="mt-2 space-y-1 text-sm text-slate-600">
              <li><Link href="/ledger" className="hover:text-[#0f3d2e]">Free ledger</Link></li>
              <li><Link href="/checker" className="hover:text-[#0f3d2e]">Eligibility checker</Link></li>
              <li><Link href="/packet" className="hover:text-[#0f3d2e]">Evidence packet</Link></li>
              <li><Link href="/pricing" className="hover:text-[#0f3d2e]">Pricing</Link></li>
              <li><Link href="/free-checklist" className="hover:text-[#0f3d2e]">Free SAM.gov checklist</Link></li>
              {signedIn && (
                <li><Link href="/dashboard" className="hover:text-[#0f3d2e]">Member dashboard</Link></li>
              )}
            </ul>
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-900">Support</p>
            <ul className="mt-2 space-y-1 text-sm text-slate-600">
              <li><Link href="/faq" className="hover:text-[#0f3d2e]">FAQ</Link></li>
            </ul>
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-900">Legal</p>
            <ul className="mt-2 space-y-1 text-sm text-slate-600">
              <li><Link href="/legal/terms" className="hover:text-[#0f3d2e]">Terms of Service</Link></li>
              <li><Link href="/legal/privacy" className="hover:text-[#0f3d2e]">Privacy Policy</Link></li>
              <li><Link href="/legal/refunds" className="hover:text-[#0f3d2e]">Refund Policy</Link></li>
            </ul>
          </div>
        </div>
        <div className="mt-8 rounded-lg bg-white p-4 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200">
          <p>
            <strong className="text-slate-800">Disclosure:</strong> SAM.gov is an official website of the United States
            government and is free to use. BidReceipt is an independent private service. It is not a government
            agency and is not affiliated with or endorsed by SAM.gov, the General Services Administration, the Small
            Business Administration, or any government agency. Eligibility output is evidence, not a determination.
            Fees are flat fees only, with no success fees. Free help is available through APEX Accelerators. No
            registration, eligibility, award, earnings, or other outcome is guaranteed.
          </p>
        </div>
        <p className="mt-4 text-xs text-slate-500">© 2026 BidReceipt. All rights reserved.</p>
      </div>
    </footer>
  );
}
