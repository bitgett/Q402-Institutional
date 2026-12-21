/**
 * Per-connection consent storage for the remote MCP endpoint, with human
 * approval.
 *
 * Every fund-moving preview is stored with its exact canonical intent and an
 * unguessable approval id. The confirm call only executes after the signed-in
 * owner opens /oauth/approve/{id}, sees that stored intent, and presses
 * Approve — so neither the AI nor the connected app can complete a payment on
 * its own. Keys are namespaced by grant; `claim` is SET NX, so one approval
 * can never execute twice, even across serverless instances.
 */
import { kv } from "@vercel/kv";
import type { RemoteConsentBackend, RemoteConsentRecord } from "@quackai/q402-mcp/remote";
import { rateLimit } from "@/app/lib/ratelimit";
import { KV_NS, OAUTH_ISSUER, rl } from "./config";
import { getLiveGrant } from "./store";
import { randomToken, sha256Hex } from "./util";

const recKey = (grantId: string, t: string) => `${KV_NS}:mcp_consent:${grantId}:${t}`;
const usedKey = (grantId: string, t: string) => `${KV_NS}:mcp_consent_used:${grantId}:${t}`;
const approvalKey = (id: string) => `${KV_NS}:mcp_approval:${id}`;

/** Largest intent we store and show; the library refuses bigger ones too. */
export const MAX_INTENT_CHARS = 16_384;
/** New approval links per connection per 10 minutes (bounds KV use). */
const APPROVALS_PER_WINDOW = 30;

export interface ApprovalHandle {
  grantId: string;
  token: string;
}

/**
 * The stored intent is what the page shows, and its hash is what the confirm
 * call is checked against. They must be the same text, or the page could show
 * one thing while another runs (audit round 3).
 */
export function intentIsIntact(record: Pick<RemoteConsentRecord, "intent" | "intentHash"> | null | undefined): record is RemoteConsentRecord & { intent: string } {
  return (
    !!record &&
    typeof record.intent === "string" &&
    record.intent.length > 0 &&
    record.intent.length <= MAX_INTENT_CHARS &&
    typeof record.intentHash === "string" &&
    record.intentHash.toLowerCase() === "0x" + sha256Hex(record.intent)
  );
}

export function consentBackendFor(grantId: string): RemoteConsentBackend {
  return {
    requireApproval: true,
    async put(token, record, ttlSec) {
      // Fail closed (the tool then sends nothing): unreadable intents never get a link.
      if (!intentIsIntact(record)) throw new Error("intent missing, too large or not matching its hash");
      if (!(await rateLimit(grantId, rl("approval-new"), APPROVALS_PER_WINDOW, 600))) {
        throw new Error("too many pending approvals for this connection");
      }
      const approvalId = "ap_" + randomToken(16);
      const approvalUrl = `${OAUTH_ISSUER}/oauth/approve/${approvalId}`;
      await kv.set(approvalKey(approvalId), { grantId, token } satisfies ApprovalHandle, { ex: ttlSec });
      await kv.set(recKey(grantId, token), { ...record, approvalUrl }, { ex: ttlSec });
      return { approvalUrl };
    },
    async get(token) {
      return (await kv.get<RemoteConsentRecord>(recKey(grantId, token))) ?? null;
    },
    async claim(token, ttlSec) {
      // Last step before paying: the app may have been disconnected, or its
      // 90 days may have ended, since this call started.
      if (!(await getLiveGrant(grantId))) return false;
      const r = await kv.set(usedKey(grantId, token), 1, { nx: true, ex: ttlSec });
      return r === "OK";
    },
  };
}

// ── host side of the approval page ──────────────────────────────────────

export async function getApproval(approvalId: unknown): Promise<{ handle: ApprovalHandle; record: RemoteConsentRecord } | null> {
  if (typeof approvalId !== "string" || !/^ap_[A-Za-z0-9_-]{22}$/.test(approvalId)) return null;
  const handle = await kv.get<ApprovalHandle>(approvalKey(approvalId));
  if (!handle || typeof handle.grantId !== "string" || typeof handle.token !== "string") return null;
  const record = await kv.get<RemoteConsentRecord>(recKey(handle.grantId, handle.token));
  if (!record) return null;
  return { handle, record };
}

/** Mark approved. XX + KEEPTTL: never re-creates an expired record or extends it. */
export async function markApproved(handle: ApprovalHandle, record: RemoteConsentRecord): Promise<boolean> {
  const r = await kv.set(
    recKey(handle.grantId, handle.token),
    { ...record, approvedAt: new Date().toISOString() },
    { xx: true, keepTtl: true },
  );
  return r === "OK";
}

/**
 * Rejected: the token can never be confirmed (burn it). false = it was
 * already used (the payment ran) or already rejected, so nothing changed.
 */
export async function markRejected(handle: ApprovalHandle): Promise<boolean> {
  const r = await kv.set(usedKey(handle.grantId, handle.token), 1, { nx: true, ex: 24 * 60 * 60 });
  if (r !== "OK") return false;
  await kv.del(recKey(handle.grantId, handle.token));
  return true;
}
