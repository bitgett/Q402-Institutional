import type { Metadata } from "next";
import type { ReactNode } from "react";

// The pay page itself is a client component, so its route metadata lives
// here. Payment request links are created by anyone with an API key and
// are meant to be shared directly, never discovered through search.
export const metadata: Metadata = {
  title: "Payment request · Q402",
  description: "Q402 payment request. The payee identity is not verified by Q402.",
  robots: { index: false, follow: false },
};

export default function PayRequestLayout({ children }: { children: ReactNode }) {
  return children;
}
