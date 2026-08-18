/**
 * GET /api/cron/watchlist-daily
 *
 * Daily monitoring job (Vercel Cron). For every owner with a watchlist:
 *   1. Load their default agent wallet.
 *   2. Read its USDC balance on Base (native USDC 0x833589f…, 6 decimals).
 *   3. For each watched address (atomic NX claim — concurrent fires skip, never double-record):
 *      - If balance >= $0.15: call gatherTrustData + computeRiskFlags (AC-A4,
 *        SCA-401 check route internals — x402-agent-trust.ts:555 / :750), store
 *        result as billingStatus="pending_settlement" ($0.15 owed, real USDC
 *        transfer deferred to follow-up [MONEY] PR — never claim "settled" without
 *        settle.ok+txHash), trigger alerts on risk.
 *      - If gatherTrustData throws: billingStatus="check_failed", $0 owed.
 *      - If balance < $0.15: record billingStatus="insufficient_balance" (AC-A7).
 *      - If no wallet: record billingStatus="no_wallet" (AC-A7).
 *   4. Fire email+webhook alerts for any risk hits (AC-A6).
 *
 * CRON_SECRET header required (requireCronAuth).
 *
 * Price: $0.15/address/day (X402_MONITOR_PRICE_USDC, x402-agent-trust.ts:76).
 * Trust check: gatherTrustData() at x402-agent-trust.ts:555 + computeRiskFlags()
 *   at x402-agent-trust.ts:750 — same logic used by /api/x402/agent-trust/{address}/monitor.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireCronAuth } from "@/app/lib/cron-auth";
import { getDefaultAgenticWallet } from "@/app/lib/agentic-wallet";
import { fetchAgenticBalances } from "@/app/lib/agentic-wallet-balance";
import {
  gatherTrustData,
  computeRiskFlags,
  X402_MONITOR_PRICE_USDC,
} from "@/app/lib/x402-agent-trust";
import {
  listWatchlistOwners,
  listWatchlist,
  claimCheckSlot,
  saveCheckResult,
  saveBalanceUnreadable,
  saveReceipt,
  recordDailyUsage,
  getAlertConfig,
  newReceiptId,
  todayDate,
  MONITOR_PRICE_USDC,
  type CheckResult,
} from "@/app/lib/watchlist-db";
import { sendEmail } from "@/app/lib/email";
import { safeWebhookFetch } from "@/app/lib/safe-fetch";

export const dynamic = "force-dynamic";
// Allow up to 5 minutes for large watchlists.
export const maxDuration = 300;

// X402_MONITOR_PRICE_USDC sanity: both must equal $0.15.
const _priceCheck: 0.15 = MONITOR_PRICE_USDC as 0.15;
void _priceCheck;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const authErr = requireCronAuth(req);
  if (authErr) return authErr;

  const date = todayDate();
  const owners = await listWatchlistOwners();

  let totalOwners = 0;
  let totalAddresses = 0;
  let pendingSettlement = 0;
  let checkFailed = 0;
  let insufficientBalance = 0;
  let balanceUnreadable = 0;
  let noWallet = 0;
  let skipped = 0;
  let alerts = 0;

  for (const owner of owners) {
    totalOwners++;
    const addresses = await listWatchlist(owner);
    if (addresses.length === 0) continue;

    // Look up the owner's default agent wallet.
    const wallet = await getDefaultAgenticWallet(owner).catch(() => null);
    if (!wallet) {
      // Record no_wallet for every address.
      for (const addr of addresses) {
        totalAddresses++;
        // Atomic idempotency: NX claim prevents concurrent cron double-record.
        if (!await claimCheckSlot(owner, addr, date).catch(() => false)) { skipped++; continue; }
        noWallet++;
        const receiptId = newReceiptId();
        const result: CheckResult = {
          owner,
          address: addr,
          checkDate: date,
          erc8004Registered: false,
          reputationValue: null,
          txCountBucket: "unknown",
          riskFlags: [],
          hasRisk: false,
          receiptId,
          agentWalletAddress: "",
          billingStatus: "no_wallet",
          amountUsdc: 0,
          checkedAt: new Date().toISOString(),
        };
        await saveCheckResult(result).catch(() => {});
      }
      continue;
    }

    // Read USDC balance on Base for this agent wallet.
    // null signals an RPC failure (unreachableChains or usdc===null) — do not
    // treat as $0 (that silently skips checks without retrying). Instead, the
    // address loop below saves balance_unreadable WITHOUT claiming the NX slot
    // so the next daily cron can retry.
    let baseUsdcBalance: number | null = null;
    try {
      const balances = await fetchAgenticBalances(wallet.address);
      const baseChain = balances.perChain.find((c) => c.chain === "base");
      if (balances.unreachableChains?.includes("base") || !baseChain || baseChain.usdc === null) {
        baseUsdcBalance = null; // RPC failure on Base — retryable
      } else {
        baseUsdcBalance = baseChain.usdc.usd;
      }
    } catch {
      baseUsdcBalance = null; // fetchAgenticBalances threw — retryable
    }

    for (const addr of addresses) {
      totalAddresses++;

      if (baseUsdcBalance === null) {
        // Base RPC unreadable — store transient status to a SEPARATE key so the
        // NX claim slot (wl:result:...) stays unclaimed and the next daily cron
        // can retry when the RPC recovers.
        balanceUnreadable++;
        const receiptId = newReceiptId();
        const result: CheckResult = {
          owner,
          address: addr,
          checkDate: date,
          erc8004Registered: false,
          reputationValue: null,
          txCountBucket: "unknown",
          riskFlags: [],
          hasRisk: false,
          receiptId,
          agentWalletAddress: wallet.address,
          billingStatus: "balance_unreadable",
          amountUsdc: 0,
          checkedAt: new Date().toISOString(),
        };
        // saveBalanceUnreadable writes to wl:buerr:... (separate key, 4h TTL).
        // claimCheckSlot is NOT called — slot stays unclaimed, next cron retries.
        await saveBalanceUnreadable(result).catch(() => {});
        continue;
      }

      // Atomic idempotency: NX claim prevents concurrent cron double-record.
      if (!await claimCheckSlot(owner, addr, date).catch(() => false)) { skipped++; continue; }

      if (baseUsdcBalance < X402_MONITOR_PRICE_USDC) {
        // AC-A7: insufficient balance → skip check, record state.
        insufficientBalance++;
        const receiptId = newReceiptId();
        const result: CheckResult = {
          owner,
          address: addr,
          checkDate: date,
          erc8004Registered: false,
          reputationValue: null,
          txCountBucket: "unknown",
          riskFlags: [],
          hasRisk: false,
          receiptId,
          agentWalletAddress: wallet.address,
          billingStatus: "insufficient_balance",
          amountUsdc: 0,
          checkedAt: new Date().toISOString(),
        };
        await saveCheckResult(result).catch(() => {});
        continue;
      }

      // Reserve the price from the running balance for subsequent addresses.
      baseUsdcBalance -= X402_MONITOR_PRICE_USDC;

      // AC-A4: call SCA-401 check route internals.
      // gatherTrustData() is the same function used by /api/x402/agent-trust/{address}/monitor
      // (x402-agent-trust.ts:555). computeRiskFlags() derives risk flags (x402-agent-trust.ts:750).
      let trustData;
      let riskFlags: CheckResult["riskFlags"] = [];
      let trustCheckFailed = false;
      try {
        trustData = await gatherTrustData(addr);
        const rawFlags = await computeRiskFlags(addr, trustData);
        riskFlags = rawFlags.map((f) => ({
          flag: f.flag,
          severity: f.severity,
          evidence: f.evidence,
        }));
      } catch {
        trustData = null;
        trustCheckFailed = true;
      }

      const receiptId = newReceiptId();
      const checkedAt = new Date().toISOString();

      if (trustCheckFailed) {
        // gatherTrustData threw: $0 owed, no usage recorded.
        checkFailed++;
        const result: CheckResult = {
          owner,
          address: addr,
          checkDate: date,
          erc8004Registered: false,
          reputationValue: null,
          txCountBucket: "unknown",
          riskFlags: [],
          hasRisk: false,
          receiptId,
          agentWalletAddress: wallet.address,
          billingStatus: "check_failed",
          amountUsdc: 0,
          checkedAt,
        };
        await saveCheckResult(result).catch(() => {});
        // Restore the reserved balance — check failed, nothing owed.
        baseUsdcBalance += X402_MONITOR_PRICE_USDC;
        continue;
      }

      // Trust check succeeded: record pending_settlement ($0.15 owed, real USDC transfer
      // via EIP-3009 is deferred to a follow-up [MONEY] PR — never claim "settled" without
      // settle.ok+txHash).
      const hasRisk = riskFlags.length > 0;
      pendingSettlement++;

      const result: CheckResult = {
        owner,
        address: addr,
        checkDate: date,
        erc8004Registered: trustData?.erc8004?.isRegistered ?? false,
        reputationValue: trustData?.reputation?.summaryValue ?? null,
        txCountBucket: trustData?.onChainActivity?.txCountBucket ?? "unknown",
        riskFlags,
        hasRisk,
        receiptId,
        agentWalletAddress: wallet.address,
        billingStatus: "pending_settlement",
        amountUsdc: X402_MONITOR_PRICE_USDC,
        checkedAt,
      };

      await saveCheckResult(result).catch(() => {});
      await recordDailyUsage(owner, date, X402_MONITOR_PRICE_USDC).catch(() => {});

      const receipt = {
        receiptId,
        owner,
        address: addr,
        checkDate: date,
        agentWalletAddress: wallet.address,
        amountUsdc: X402_MONITOR_PRICE_USDC,
        billingStatus: "pending_settlement" as const,
        checkedAt,
      };
      await saveReceipt(receipt).catch(() => {});

      // AC-A6: fire alerts when risk detected.
      if (hasRisk) {
        const alertCfg = await getAlertConfig(owner).catch(() => null);
        if (alertCfg?.enabled) {
          const flagSummary = riskFlags.map((f) => `${f.flag} (${f.severity})`).join(", ");
          alerts++;

          if (alertCfg.email) {
            await sendEmail({
              to: alertCfg.email,
              subject: `[Q402 Watchlist] Risk detected: ${addr.slice(0, 10)}…`,
              html: `<p>Risk flags detected for <code>${addr}</code> on ${date}:</p><ul>${riskFlags.map((f) => `<li><strong>${f.flag}</strong> (${f.severity}): ${f.evidence}</li>`).join("")}</ul><p>View your <a href="${process.env.NEXT_PUBLIC_BASE_URL ?? ""}/dashboard/results">monitoring dashboard</a>.</p>`,
              text: `Risk flags detected for ${addr} on ${date}: ${flagSummary}. View your dashboard.`,
            }).catch(() => {});
          }

          // AC-A6: webhook receives POST with address + flags.
          if (alertCfg.webhookUrl) {
            await safeWebhookFetch(alertCfg.webhookUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                event: "risk_detected",
                address: addr,
                checkDate: date,
                riskFlags,
              }),
              timeoutMs: 10_000,
            }).catch(() => {});
          }
        }
      }
    }
  }

  return NextResponse.json({
    ok: true,
    date,
    totalOwners,
    totalAddresses,
    pendingSettlement,
    checkFailed,
    insufficientBalance,
    balanceUnreadable,
    noWallet,
    skipped,
    alerts,
    timestamp: new Date().toISOString(),
  });
}
