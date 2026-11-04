import type { Metadata } from "next";
import type { ReactNode } from "react";

// Design preview of the onboarding states (client page, so metadata lives here).
export const metadata: Metadata = {
  title: "Onboarding preview · Q402",
  robots: { index: false, follow: false },
};

export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return children;
}
