import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getReceipt, publicView, type Receipt } from "@/app/lib/receipt";
import ReceiptCard from "./ReceiptCard";
import Navbar from "@/app/components/Navbar";
import Footer from "@/app/components/Footer";

// Receipt pages are dynamic — they read KV per request and the webhook
// delivery state can change between renders.
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const receipt = /^rct_[0-9a-f]{24}$/.test(id) ? await getReceipt(id) : null;
  if (!receipt) return { title: "Receipt not found · Q402" };

  const view = publicView(receipt);
  const title = `${view.tokenAmount} ${view.token} · Q402 ${view.sandbox ? "Sandbox Receipt" : "Receipt"}`;
  const desc  = view.sandbox
    ? `Simulated Q402 receipt, not a real payment. ${chainLabel(view.chain)}.`
    : `Q402 settlement receipt on ${chainLabel(view.chain)}. Tx ${view.txHash.slice(0, 10)}…`;

  return {
    title,
    description: desc,
    robots: { index: false, follow: false, nocache: true },
    openGraph: {
      title,
      description: desc,
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: desc,
    },
  };
}

export default async function ReceiptPage({
  params,
}: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^rct_[0-9a-f]{24}$/.test(id)) notFound();

  const receipt = await getReceipt(id);
  if (!receipt) notFound();

  return (
    <div style={{ minHeight: "100vh", background: "var(--q-white)" }}>
      <Navbar />
      <ReceiptCard initialReceipt={publicView(receipt) as Receipt} />
      <Footer />
    </div>
  );
}

// Lightweight chain labels mirrored from wallet.ts so this page can render
// without pulling the full client-only WALLET_CHAINS module.
function chainLabel(chain: string): string {
  switch (chain) {
    case "bnb":       return "BNB Chain";
    case "eth":       return "Ethereum";
    case "avax":      return "Avalanche";
    case "xlayer":    return "X Layer";
    case "stable":    return "Stable";
    case "mantle":    return "Mantle";
    case "injective": return "Injective EVM";
    case "monad":     return "Monad";
    case "scroll":    return "Scroll";
    case "arbitrum":  return "Arbitrum One";
    default:          return chain;
  }
}
