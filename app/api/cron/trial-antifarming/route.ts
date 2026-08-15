/**
 * GET /api/cron/trial-antifarming
 *
 * AC-8: Weekly self-audit for trial gas sponsorship anti-farming.
 *
 * Clusters trial payer wallets by their first funding source (the first
 * `fromUser` seen on a trial relay, stored in `trial:funder:{addr}` via
 * setTrialFundingParent). Any cluster of ≥5 wallets sharing one parent
 * wallet gets trial gas sponsorship auto-suspended pending human review.
 * A 4-wallet cluster is untouched.
 *
 * Failure mode: per-wallet suspension failures are logged but don't abort
 * the run. The ledger records which wallets were suspended so the ops team
 * can audit or lift suspensions manually.
 *
 * Cadence: Vercel cron Sunday 04:00 UTC (`0 4 * * 0`). ISO-week dedup key
 * means even a double-fire is a safe no-op (second run within the same
 * week exits early after loading the finished ledger).
 */

import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";

import { requireCronAuth } from "@/app/lib/cron-auth";
import { suspendTrialSponsorship } from "@/app/lib/db";
import { CRON_NAMES, recordCronStatus } from "@/app/lib/cron-status";

export const runtime = "nodejs";
export const maxDuration = 120;

/** Minimum cluster size to trigger auto-suspension. */
const CLUSTER_THRESHOLD = 5;

/** Max SCAN iterations — limits runtime on large KV stores. */
const MAX_SCAN_ITERS = 500;
const SCAN_COUNT = 200;

interface WeekLedger {
  isoWeek: string;
  startedAt: number;
  endedAt?: number;
  clustersFound: number;
  walletsScanned: number;
  walletsSuspended: string[];
  errors: string[];
}

function currentIsoWeek(): string {
  const d = new Date();
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const ledgerKey = (isoWeek: string) => `cron:antifarming:ledger:${isoWeek}`;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const denial = requireCronAuth(req);
  if (denial) return denial;

  const isoWeek = currentIsoWeek();
  const runStartedAt = Date.now();

  try {
    // Idempotency — skip if this week's run already completed.
    const existing = await kv.get<WeekLedger>(ledgerKey(isoWeek));
    if (existing?.endedAt) {
      const result = {
        ok: true,
        isoWeek,
        reused: true,
        clustersFound:    existing.clustersFound,
        walletsSuspended: existing.walletsSuspended.length,
        walletsScanned:   existing.walletsScanned,
      };
      await recordCronStatus(CRON_NAMES.TRIAL_ANTIFARMING, {
        lastStatus: "success",
        lastResult: result,
        durationMs: Date.now() - runStartedAt,
      });
      return NextResponse.json(result);
    }

    // ── Scan all trial:funder:* keys ─────────────────────────────────────
    const funderMap = new Map<string, string[]>(); // parent → [walletAddr, ...]
    let cursor: string | number = 0;
    let scanIters = 0;
    let walletsScanned = 0;

    do {
      let page: string[];
      try {
        const res: [string | number, string[]] = await kv.scan(cursor, {
          match: "trial:funder:*",
          count: SCAN_COUNT,
        });
        cursor = res[0];
        page = res[1];
      } catch (e) {
        throw new Error(`kv_scan_failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      scanIters++;

      for (const key of page) {
        const walletAddr = key.slice("trial:funder:".length);
        if (!walletAddr) continue;
        walletsScanned++;
        try {
          const parent = await kv.get<string>(key);
          if (!parent) continue;
          const cluster = funderMap.get(parent) ?? [];
          cluster.push(walletAddr);
          funderMap.set(parent, cluster);
        } catch {
          // Best-effort — skip one wallet on KV blip.
        }
      }
    } while (cursor !== "0" && cursor !== 0 && scanIters < MAX_SCAN_ITERS);

    // ── Suspend clusters of ≥ CLUSTER_THRESHOLD ──────────────────────────
    const ledger: WeekLedger = {
      isoWeek,
      startedAt: runStartedAt,
      clustersFound:    0,
      walletsScanned,
      walletsSuspended: [],
      errors:           [],
    };

    for (const [parent, wallets] of funderMap.entries()) {
      if (wallets.length < CLUSTER_THRESHOLD) continue;
      ledger.clustersFound++;
      for (const walletAddr of wallets) {
        try {
          await suspendTrialSponsorship(walletAddr);
          ledger.walletsSuspended.push(walletAddr);
        } catch (e) {
          const msg = `suspend_failed:${walletAddr}: ${e instanceof Error ? e.message : String(e)}`;
          console.error(`[trial-antifarming] ${msg}`);
          ledger.errors.push(msg.slice(0, 200));
        }
      }
      console.log(`[trial-antifarming] suspended cluster: parent=${parent} size=${wallets.length}`);
    }

    ledger.endedAt = Date.now();
    await kv.set(ledgerKey(isoWeek), ledger);

    const result = {
      ok: true,
      isoWeek,
      walletsScanned,
      clustersFound:    ledger.clustersFound,
      walletsSuspended: ledger.walletsSuspended.length,
      errors:           ledger.errors.length,
    };
    await recordCronStatus(CRON_NAMES.TRIAL_ANTIFARMING, {
      lastStatus: "success",
      lastResult: result,
      durationMs: Date.now() - runStartedAt,
    });
    return NextResponse.json(result);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error("[trial-antifarming] run aborted:", e);
    await recordCronStatus(CRON_NAMES.TRIAL_ANTIFARMING, {
      lastStatus: "error",
      lastError:  reason.slice(0, 500),
      durationMs: Date.now() - runStartedAt,
    });
    return NextResponse.json(
      { error: "trial_antifarming_failed", message: reason.slice(0, 200) },
      { status: 502 },
    );
  }
}
