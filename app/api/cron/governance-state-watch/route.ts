/**
 * GET /api/cron/governance-state-watch
 *
 * Polls Moonwell proposal IDs registered in the governance watch set and
 * invalidates cached analysis results when a proposal reaches "closed"
 * (the terminal state in Snapshot: defeated / succeeded / executed / canceled).
 *
 * State source: Snapshot GraphQL (hub.snapshot.org/graphql) — aligned with
 * SCA-547 / dao-ingestion which uses Snapshot as the canonical source for
 * Moonwell. Proposal IDs are Snapshot hash strings, not on-chain uint256s.
 *
 * Background: x402 governance router caches analysis results for closed
 * proposals (TTL 86400s). For proposals that were still active when first
 * encountered, the router registers them in the watch set via
 * `governanceWatchAdd`. This cron checks their Snapshot state each tick;
 * on a "closed" transition it calls `governanceCacheInvalidate` so the next
 * x402 request triggers a fresh analysis (which will then be written with
 * the 86400s terminal TTL).
 *
 * Auth: shared CRON_SECRET via Authorization header (requireCronAuth).
 * Schedule: registered in vercel.json — every 5 minutes.
 * Runtime: nodejs. maxDuration: 60s.
 *
 * Failure posture: Snapshot fetch failures for individual proposals are counted
 * and returned but do not abort the cron; the proposal stays in the watch set
 * and is retried on the next tick. The cron never throws — it always returns
 * a JSON response so Vercel can record the invocation result.
 */

import { NextRequest, NextResponse } from "next/server";

import { requireCronAuth } from "@/app/lib/cron-auth";
import { recordCronStatus, CRON_NAMES } from "@/app/lib/cron-status";
import {
  DAO_CONFIG,
  type ProposalState,
  isTerminalState,
  governanceCacheInvalidate,
  governanceWatchGet,
  governanceWatchRemove,
} from "@/app/lib/governance-cache";

export const runtime = "nodejs";
export const maxDuration = 60;

const SNAPSHOT_GQL = "https://hub.snapshot.org/graphql";
const SNAPSHOT_TIMEOUT_MS = 10_000;

/**
 * Fetch the current Snapshot state for a proposal.
 * Returns null when the fetch fails or the proposal is not found.
 * Maps Snapshot's "active" → "active", "pending" → "pending", anything else → "closed".
 */
async function fetchSnapshotState(
  proposalId: string,
): Promise<ProposalState | null> {
  try {
    const res = await fetch(SNAPSHOT_GQL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: `query ($id: String!) { proposal(id: $id) { state } }`,
        variables: { id: proposalId },
      }),
      signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { proposal?: { state?: string } | null };
    };
    const raw = json.data?.proposal?.state;
    if (!raw) return null;
    if (raw === "active") return "active";
    if (raw === "pending") return "pending";
    return "closed";
  } catch {
    return null;
  }
}

interface DaoResult {
  watched: number;
  checked: number;
  invalidated: number;
  failed: number;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const denial = requireCronAuth(req);
  if (denial) return denial;

  const startedAt = Date.now();
  const results: Record<string, DaoResult> = {};
  let totalInvalidated = 0;
  let totalFailed = 0;

  for (const dao of Object.keys(DAO_CONFIG) as Array<keyof typeof DAO_CONFIG>) {
    if (!DAO_CONFIG[dao].enabled) continue;

    const daoResult: DaoResult = { watched: 0, checked: 0, invalidated: 0, failed: 0 };
    results[dao] = daoResult;

    let watchedIds: string[];
    try {
      watchedIds = await governanceWatchGet(dao);
    } catch (e) {
      console.error(`[governance-state-watch] watch list read failed for ${dao}:`, e);
      daoResult.failed++;
      totalFailed++;
      continue;
    }

    daoResult.watched = watchedIds.length;

    for (const proposalId of watchedIds) {
      daoResult.checked++;
      try {
        const state = await fetchSnapshotState(proposalId);
        if (state === null) {
          // Snapshot fetch failed — leave in watch set, retry next tick.
          console.error(
            `[governance-state-watch] Snapshot fetch failed for ${dao}:${proposalId}`,
          );
          daoResult.failed++;
          totalFailed++;
          continue;
        }
        if (isTerminalState(state)) {
          await governanceCacheInvalidate(dao, proposalId);
          await governanceWatchRemove(dao, proposalId);
          daoResult.invalidated++;
          totalInvalidated++;
        }
        // Still active / pending → stay in watch set.
      } catch (e) {
        console.error(
          `[governance-state-watch] unexpected error for ${dao}:${proposalId}:`,
          e,
        );
        daoResult.failed++;
        totalFailed++;
      }
    }
  }

  const durationMs = Date.now() - startedAt;
  await recordCronStatus(CRON_NAMES.GOVERNANCE_STATE_WATCH, {
    lastStatus: totalFailed > 0 ? "error" : "success",
    ...(totalFailed > 0
      ? { lastError: `${totalFailed} proposal(s) failed Snapshot state fetch` }
      : {}),
    lastResult: { totalInvalidated, totalFailed, byDao: results },
    durationMs,
  });

  return NextResponse.json({
    ok: true,
    totalInvalidated,
    totalFailed,
    byDao: results,
    durationMs,
    asOf: new Date().toISOString(),
  });
}
