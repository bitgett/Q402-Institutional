import { NextRequest, NextResponse } from "next/server";
import {
  getSubscription,
  generateApiKey,
  setSubscription,
  deactivateApiKey,
  addScopedCredits,
  type Subscription,
} from "@/app/lib/db";
import { rateLimit, getClientIP } from "@/app/lib/ratelimit";
import { checkAdminSecret } from "@/app/lib/admin-auth";

export const runtime = "nodejs";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DEFAULT_CREDITS = 1_000;
const MAX_CREDITS = 100_000;

function maskKey(key: string): string {
  // Show prefix + first 4 chars of random part; mask remainder.
  if (key.length <= 14) return key;
  return key.slice(0, 14) + "****";
}

/**
 * POST /api/keys/provision-internal
 *
 * Admin-only endpoint that creates or updates an address's subscription to
 * plan "internal" (non-trial, non-expiring, paid-pool funded) and mints a
 * fresh paid-slot API key for it. Intended for internal company MCP keys that
 * must not be subject to the 30-day trial expiry.
 *
 * Auth: x-admin-secret header (checkAdminSecret)
 * Body: { address, credits?: number (default 1000, max 100_000), label?: string }
 * Response: { success, plan, apiKeyMasked, apiKey }
 *   — full apiKey appears once only; never logged.
 *
 * Idempotent: repeated calls for the same address rotate the key (safe order:
 * create new → point subscription → deactivate old) and APPEND the requested
 * credits to quota:paid:{addr} (non-overwrite).
 */
export async function POST(req: NextRequest) {
  const ip = getClientIP(req);
  // Rate limit mirrors admin-generate: 10 requests per 60 s per source IP.
  if (!(await rateLimit(ip, "admin-generate", 10, 60))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  if (!checkAdminSecret(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { address?: unknown; credits?: unknown; label?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Validate address
  const rawAddress = body.address;
  if (typeof rawAddress !== "string" || !ADDRESS_RE.test(rawAddress)) {
    return NextResponse.json({ error: "Valid EVM address required" }, { status: 400 });
  }
  const address = rawAddress.toLowerCase();

  // Validate credits
  const rawCredits = body.credits;
  const credits = rawCredits === undefined ? DEFAULT_CREDITS : rawCredits;
  if (
    typeof credits !== "number" ||
    !Number.isInteger(credits) ||
    credits < 0 ||
    credits > MAX_CREDITS
  ) {
    return NextResponse.json(
      { error: `credits must be an integer 0–${MAX_CREDITS}` },
      { status: 400 },
    );
  }

  // Validate label
  const rawLabel = body.label;
  if (rawLabel !== undefined && typeof rawLabel !== "string") {
    return NextResponse.json({ error: "label must be a string" }, { status: 400 });
  }
  const label: string | undefined = typeof rawLabel === "string" ? rawLabel : undefined;

  const existingSub = await getSubscription(address);
  const oldKey = existingSub?.apiKey || null;

  // Safe key ordering (matches rotateApiKey / admin-generate pattern):
  //   1. Create new key  — if this fails, old key still works
  //   2. Add credits     — atomic INCRBY, safe at any point
  //   3. Point sub at it — if this fails, old key still works
  //   4. Deactivate old  — best-effort; dangling-active > lockout
  const newKey = await generateApiKey(address, "internal");

  // Append credits to paid pool before updating subscription so the
  // mirror balance we write below reflects the current state.
  const newPaidBalance = await addScopedCredits(address, "paid", credits);

  const newSub: Subscription = existingSub
    ? {
        ...existingSub,
        plan: "internal",
        apiKey: newKey,
        paidQuotaBonus: newPaidBalance,
        quotaBonus: newPaidBalance + (existingSub.trialQuotaBonus ?? 0),
        ...(label !== undefined ? { internalLabel: label } : {}),
      }
    : {
        paidAt: "",
        apiKey: newKey,
        plan: "internal",
        txHash: "admin_grant:internal",
        amountUSD: 0,
        paidQuotaBonus: newPaidBalance,
        quotaBonus: newPaidBalance,
        ...(label !== undefined ? { internalLabel: label } : {}),
      };

  await setSubscription(address, newSub);

  if (oldKey) {
    deactivateApiKey(oldKey).catch((e) =>
      console.error(
        `[admin:provision-internal] old key deactivation failed (non-fatal): ${e}`,
      ),
    );
  }

  // Full key appears exactly once in the response body; never logged.
  return NextResponse.json({
    success: true,
    plan: "internal",
    apiKeyMasked: maskKey(newKey),
    apiKey: newKey,
  });
}
