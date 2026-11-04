/**
 * GET /api/wallet/agentic/yield/positions?walletId=0x...&chain=bnb
 *
 * A wallet's current Q402 Yield positions (balance = principal +
 * accrued) across supported chains. Read-only, moves no funds.
 *
 * Auth mirrors the hooks-config GET (low-sensitivity read of your own
 * wallet's state):
 *   - Mode C: live apiKey in the `x-api-key` HEADER (never the query —
 *     a live key is a long-lived secret and query strings leak into
 *     access logs).
 *   - Owner-sig: the dashboard's cached SESSION signature.
 * Ownership is enforced via resolveWallet (refuses cross-owner reads).
 */

import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/app/lib/auth";
import { readAuthProof } from "@/app/lib/auth-proof";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { getApiKeyRecord } from "@/app/lib/db";
import { resolveWallet } from "@/app/lib/agentic-wallet";
import { listAllPositionsSettled, yieldSupportedChains, type YieldPosition, type YieldWithdrawalRequest } from "@/app/lib/yield";
import { zircuitConfiguredChains, zircuitWithdrawalRequests } from "@/app/lib/yield/zircuit";

export const runtime = "nodejs";

async function ownerFromApiKey(apiKey: string | undefined): Promise<string | NextResponse | null> {
  if (!apiKey || apiKey.length === 0) return null;
  if (apiKey.startsWith("q402_test_") || apiKey.startsWith("q402_sandbox_") || !apiKey.startsWith("q402_live_")) {
    return NextResponse.json({ error: "SANDBOX_KEY_REJECTED", message: "Use a live apiKey." }, { status: 401 });
  }
  const rec = await getApiKeyRecord(apiKey);
  if (!rec || !rec.active || rec.isSandbox) {
    return NextResponse.json({ error: "INVALID_API_KEY" }, { status: 401 });
  }
  return rec.address.toLowerCase();
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!(await rateLimit(getClientIP(req), "yield-positions", 60, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const url = new URL(req.url);
  // walletId is OPTIONAL: omit it to read your default wallet (mirrors
  // /balance and the documented MCP q402_yield_positions contract).
  const walletId = url.searchParams.get("walletId");

  // Auth: Mode C apiKey (header) OR cached session sig.
  let owner: string;
  const fromKey = await ownerFromApiKey(req.headers.get("x-api-key") ?? undefined);
  if (fromKey instanceof NextResponse) return fromKey;
  if (typeof fromKey === "string") {
    owner = fromKey;
  } else {
    const proof = readAuthProof(req);
    const auth = await requireAuth(
      url.searchParams.get("address"),
      proof.nonce,
      proof.signature,
    );
    if (typeof auth !== "string") {
      return NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status });
    }
    owner = auth;
  }

  // walletId param if supplied, default wallet otherwise (resolveWallet
  // falls back to the owner's default when walletId is null).
  const wallet = await resolveWallet(owner, walletId);
  if (!wallet) {
    return NextResponse.json(
      {
        error: "AGENTIC_WALLET_NOT_FOUND",
        message: walletId
          ? `No agentic wallet ${walletId} for this owner.`
          : "No default agentic wallet for this owner — create one (POST /api/wallet/agentic) or pass an explicit walletId.",
      },
      { status: 404 },
    );
  }
  const walletAddr = wallet.address.toLowerCase();

  const chainParam = url.searchParams.get("chain");
  // Chains where Zircuit is wired are read even when deposits are off there, so a
  // position or a pending withdraw request never disappears behind the deposit flag.
  const chains = chainParam
    ? [chainParam]
    : Array.from(new Set([...yieldSupportedChains(), ...zircuitConfiguredChains()]));

  // Strict per-VENUE reads: a real "no position" (0 balance) reports as an
  // empty list, but an RPC read FAILURE marks the chain unavailable (and names
  // the venue) — so callers never mistake "couldn't read" for "nothing
  // deposited". Venues that read cleanly on that chain are still returned.
  const results = await Promise.all(
    chains.map(async (c) => {
      try {
        const r = await listAllPositionsSettled(c, walletAddr);
        if (r.failed.length) console.error(`[yield/positions] read failed on ${c}: ${r.failed.join(", ")}`);
        return { chain: c, positions: r.positions, failed: r.failed };
      } catch (e) {
        console.error(`[yield/positions] read failed on ${c}:`, e);
        return { chain: c, positions: [] as YieldPosition[], failed: ["*"] };
      }
    }),
  );

  // Queued withdraw requests (Zircuit): pending from the chain + recent history.
  // Separate from positions: queued shares are no longer in the wallet's balance.
  const requestChains = chains.filter((c) => zircuitConfiguredChains().includes(c));
  const requestResults = await Promise.all(
    requestChains.map(async (c) => {
      try {
        return { chain: c, requests: await zircuitWithdrawalRequests(c, walletAddr) };
      } catch (e) {
        console.error(`[yield/positions] withdraw-request read failed on ${c}:`, e);
        return { chain: c, requests: null as YieldWithdrawalRequest[] | null };
      }
    }),
  );
  const withdrawalRequests: YieldWithdrawalRequest[] = requestResults.flatMap((r) => r.requests ?? []);
  const requestsUnavailableChains = requestResults.filter((r) => r.requests === null).map((r) => r.chain);
  const pendingWithdrawalUsd = withdrawalRequests
    .filter((r) => r.status === "pending")
    .reduce((acc, r) => acc + Number(r.estimatedAssets), 0);

  const positions: YieldPosition[] = results.flatMap((r) => r.positions);
  const unavailableChains = results.filter((r) => r.failed.length > 0).map((r) => r.chain);
  const unavailableVenues = results.flatMap((r) => r.failed.map((p) => `${r.chain}:${p}`));
  const totalUsd = positions.reduce((acc, p) => acc + Number(p.balance), 0);

  const body = {
    walletId: walletAddr,
    positions,
    totalSuppliedUsd: totalUsd,
    // Queued (not yet paid out) Zircuit withdrawals. Not part of totalSuppliedUsd.
    withdrawalRequests,
    pendingWithdrawalUsd,
    // Request-read failures are reported on their own list (positions on that
    // chain may be fine); clients should treat pending withdrawals as unknown there.
    ...(requestsUnavailableChains.length > 0 ? { withdrawalRequestsUnavailableChains: requestsUnavailableChains } : {}),
    // Present only when at least one chain's read failed. When set, the
    // position list / total cover ONLY the chains that read cleanly —
    // treat the figures as partial, not as "no position" on the rest.
    ...(unavailableChains.length > 0 ? { unavailable: true, unavailableChains, unavailableVenues } : {}),
    asOf: new Date().toISOString(),
  };

  // If NOTHING could be read (every chain had a failed venue, no position came back
  // and no withdraw-request read succeeded), the payload would otherwise look like
  // "no positions anywhere": surface a 503 so the caller knows it's a read failure,
  // not an empty wallet. A request read that worked keeps this a partial 200, so the
  // pending Zircuit requests (and their cancel) stay visible while another venue is down.
  const allFailed =
    unavailableChains.length === chains.length && chains.length > 0 && positions.length === 0 &&
    requestResults.every((r) => r.requests === null);
  return NextResponse.json(body, { status: allFailed ? 503 : 200 });
}
