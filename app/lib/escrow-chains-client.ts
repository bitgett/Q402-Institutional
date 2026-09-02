"use client";

/**
 * Browser-side helper that fetches and caches the list of enabled escrow chains
 * from GET /api/escrow/chains. Shared between EscrowComposerModal and EscrowList
 * so both components read the same data without issuing duplicate requests.
 */

export interface ChainMeta {
  key: string;
  name: string;
  chainId: number;
  explorerTx: string;
  supportsX402: boolean;
  rpc: string;
  isTestnet: boolean;
}

let cached: ChainMeta[] | null = null;
let inflight: Promise<ChainMeta[]> | null = null;

export async function getEscrowChains(): Promise<ChainMeta[]> {
  if (cached) return cached;
  if (inflight) return inflight;
  inflight = fetch("/api/escrow/chains")
    .then(async (res) => {
      if (!res.ok) return [];
      const data = (await res.json()) as { chains?: ChainMeta[] };
      cached = data.chains ?? [];
      inflight = null;
      return cached;
    })
    .catch(() => {
      inflight = null;
      return [];
    });
  return inflight;
}
