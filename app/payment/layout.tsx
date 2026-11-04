import type { Metadata } from "next";
import type { ReactNode } from "react";

// Design preview of the payment states (client page, so metadata lives here).
// Not a real payment surface, so keep it out of search.
export const metadata: Metadata = {
  title: "Payment preview · Q402",
  robots: { index: false, follow: false },
};

export default function PaymentLayout({ children }: { children: ReactNode }) {
  return children;
}
