/**
 * GET /api/trust/{address}
 *
 * Free public tier — no payment required.
 * Returns ERC-8004 identity and registration status only (SCA-401 G6 fields).
 * No deep content (reputation, onChainActivity, q402Wallet, riskFlags) is included.
 *
 * AC-B1: returns 200 with erc8004 free-layer fields.
 * AC-B3: only SCA-401 G6 fields exposed — no synthetic scores.
 * AC-B5: per-IP rate limit (TRUST_PAGE_RL_LIMIT req / TRUST_PAGE_RL_WINDOW sec).
 * AC-B6: invalid address → 400; valid no-data address → 200 empty state.
 */

import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { getAddress } from "viem";
import {
  readErc8004ForAddress,
  Erc8004Registration,
} from "@/app/lib/x402-agent-trust";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { TRUST_PAGE_RL_LIMIT, TRUST_PAGE_RL_WINDOW } from "./config";

export const dynamic = "force-dynamic";

export interface FreeTrustResponse {
  address: string;
  erc8004: {
    isRegistered: boolean;
    registrations: Erc8004Registration[];
    source: string;
  };
  _tier: "free";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ address: string }> },
): Promise<NextResponse> {
  const { address: rawAddress } = await params;

  // AC-B6: invalid address → 400
  if (!ethers.isAddress(rawAddress)) {
    return NextResponse.json({ error: "invalid EVM address" }, { status: 400 });
  }
  const address = rawAddress.toLowerCase();

  // AC-B5: per-IP rate limit — fail-open so a KV outage doesn't kill the public page
  const ip = getClientIP(req);
  const allowed = await rateLimit(ip, "trust-page", TRUST_PAGE_RL_LIMIT, TRUST_PAGE_RL_WINDOW, true);
  if (!allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  // AC-B1: query ERC-8004 identity and registration status only
  const registrations = await readErc8004ForAddress(address).catch(() => [] as Erc8004Registration[]);

  const data: FreeTrustResponse = {
    address: getAddress(address),
    erc8004: {
      isRegistered: registrations.length > 0,
      registrations,
      source:
        "ERC-8004 IdentityRegistry — BSC (0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) and Base queried",
    },
    _tier: "free",
  };

  // AC-B6: valid but no-data address → 200 with empty registrations (not 500)
  return NextResponse.json(data, { status: 200 });
}
