import type { Metadata, Viewport } from "next";
import { JetBrains_Mono } from "next/font/google";
import "./globals.css";
import Providers from "./components/Providers";
import SignupSourceCapture from "./components/SignupSourceCapture";

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://q402.quackai.ai"),
  title: "Quack AI | Gasless Payments on EVM",
  description:
    "Q402 is a gasless payment protocol for EVM chains. Your users pay zero gas. You sponsor it, invisibly and instantly.",
  openGraph: {
    title: "Q402 Agentic Wallet | Gasless payments for AI agents",
    description: "Gasless, bounded-spend wallets for AI agents. One signature, any EVM chain. MCP-native.",
    siteName: "Quack AI",
    images: [{ url: "/opengraph-image", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Q402 Agentic Wallet | Gasless payments for AI agents",
    description: "Gasless, bounded-spend wallets for AI agents. One signature, any EVM chain. MCP-native.",
    images: ["/opengraph-image"],
  },
  other: {
    "base:app_id": "6a7dd2db530f514e5de6ea9a",
  },
};

// Explicit viewport so phones render at device width (not a zoomed-out
// desktop). No maximumScale/userScalable lock — pinch-zoom stays enabled
// for accessibility.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={jetbrainsMono.variable}>
      <body className="antialiased">
        <SignupSourceCapture />
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
