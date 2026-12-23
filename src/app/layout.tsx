import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";
import Header from "@/components/Header";
import Footer from "@/components/Footer";

export const metadata: Metadata = {
  title: "BidReceipt | Every bid decision comes with receipts",
  description:
    "Free federal award ledger and eligibility evidence checker for US small businesses, plus a flat-fee evidence packet per solicitation. BidReceipt is not a government agency and is not affiliated with SAM.gov. SAM.gov registration is free.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClerkProvider
      signInUrl={process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL || "/sign-in"}
      signUpUrl={process.env.NEXT_PUBLIC_CLERK_SIGN_UP_URL || "/sign-up"}
      afterSignOutUrl="/"
    >
      <html lang="en">
        <body className="bg-white text-slate-900 antialiased">
          <Header />
          <main className="min-h-[70vh]">{children}</main>
          <Footer />
        </body>
      </html>
    </ClerkProvider>
  );
}
