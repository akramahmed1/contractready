import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { UserButton } from "@clerk/nextjs";

const links = [
  { href: "/ledger", label: "Ledger" },
  { href: "/checker", label: "Checker" },
  { href: "/packet", label: "Evidence packet" },
  { href: "/pricing", label: "Pricing" },
  { href: "/faq", label: "FAQ" },
];

export default async function Header() {
  const { userId } = await auth();
  const signedIn = Boolean(userId);

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
        <Link href="/" className="text-xl font-extrabold tracking-tight text-[#0f3d2e]">
          BidReceipt
        </Link>
        <nav className="hidden items-center gap-6 text-sm font-medium text-slate-700 md:flex">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className="hover:text-[#0f3d2e]">
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          {signedIn ? (
            <>
              <Link href="/dashboard" className="text-sm font-medium text-slate-700 hover:text-[#0f3d2e]">
                Dashboard
              </Link>
              <UserButton afterSignOutUrl="/" />
            </>
          ) : (
            <>
              <Link href="/sign-in" className="text-sm font-medium text-slate-700 hover:text-[#0f3d2e]">
                Sign in
              </Link>
              <Link
                href="/pricing"
                className="rounded-lg bg-[#0f3d2e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0c3125]"
              >
                Get started
              </Link>
            </>
          )}
        </div>
      </div>
      <div className="md:hidden border-t border-slate-100">
        <nav className="mx-auto flex max-w-6xl gap-5 overflow-x-auto px-4 py-2 text-sm font-medium text-slate-700">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className="whitespace-nowrap hover:text-[#0f3d2e]">
              {l.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
