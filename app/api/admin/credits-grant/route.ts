import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { kv } from "@vercel/kv";
import { getSubscription, addScopedCredits, setSubscription } from "@/app/lib/db";

export const runtime = "nodejs";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function adminAuth(req: NextRequest): boolean {
  const expected = process.env.ADMIN_SECRET;
  if (!expected) return false;
  const presented = req.headers.get("x-q402-admin-key") ?? "";
  if (presented.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
  } catch {
    return false;
  }
}

interface CreditsGrantBody {
  address?: unknown;
  scope?: unknown;
  amount?: unknown;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!adminAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: CreditsGrantBody;
  try {
    body = (await req.json()) as CreditsGrantBody;
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

  // Validate address
  if (typeof body.address !== "string" || !ADDRESS_RE.test(body.address)) {
    return NextResponse.json({ error: "INVALID_ADDRESS" }, { status: 400 });
  }
  const address = body.address.toLowerCase();

  // Validate scope
  if (body.scope !== "trial" && body.scope !== "paid") {
    return NextResponse.json({ error: "INVALID_SCOPE" }, { status: 400 });
  }
  const scope = body.scope;

  // Validate amount: must be an integer, > 0, <= 100000
  const amount = body.amount;
  if (
    typeof amount !== "number" ||
    !Number.isInteger(amount) ||
    amount <= 0 ||
    amount > 100_000
  ) {
    return NextResponse.json({ error: "INVALID_AMOUNT" }, { status: 400 });
  }

  // AC-5: reject if no subscription exists for this address (zero side-effects)
  const sub = await getSubscription(address);
  if (!sub) {
    return NextResponse.json({ error: "ADDRESS_NOT_FOUND" }, { status: 404 });
  }

  // AC-4 / AC-6: atomic credit grant into the requested scope only
  const newBalance = await addScopedCredits(address, scope, amount);

  // AC-8: refresh the dashboard mirror fields on the sub record.
  // For the granted scope we use the fresh incrby value.
  // For the other scope: use its scoped KV value if the key exists, else
  // preserve whatever the sub currently carries (never fall back to 0).
  const otherScope = scope === "paid" ? "trial" : "paid";
  const otherScopedRaw = await kv.get<number>(`quota:${otherScope}:${address}`);

  const paidBalance =
    scope === "paid"
      ? newBalance
      : (otherScopedRaw !== null ? otherScopedRaw : (sub.paidQuotaBonus ?? 0));

  const trialBalance =
    scope === "trial"
      ? newBalance
      : (otherScopedRaw !== null ? otherScopedRaw : (sub.trialQuotaBonus ?? 0));

  await setSubscription(address, {
    ...sub,
    paidQuotaBonus:  paidBalance,
    trialQuotaBonus: trialBalance,
    quotaBonus:      paidBalance + trialBalance,
  });

  return NextResponse.json({
    success: true,
    address,
    scope,
    granted: amount,
    balance: newBalance,
  });
}
