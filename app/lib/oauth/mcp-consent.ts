/**
 * Payment requests from the remote MCP endpoint, and their approval.
 *
 * A call that would move funds only stores a request: its exact canonical
 * intent, the call itself and an unguessable approval id. The signed-in owner
 * opens /oauth/approve/{id}, sees that intent and presses Approve; that page
 * then runs the stored call (mcp-run.ts). Nothing an app sends to the endpoint
 * can run it. Keys are namespaced by grant and `claim` is SET NX, so one
 * approval never runs twice, even across serverless instances.
 */
import { kv } from "@vercel/kv";
import type { RemoteConsentBackend, RemoteConsentRecord } from "@quackai/q402-mcp/remote";
import { rateLimit } from "@/app/lib/ratelimit";
import { KV_NS, OAUTH_ISSUER, rl } from "./config";
import { getLiveGrant } from "./store";
import type { StoredCall } from "./mcp-scope";
import { randomToken, sha256Hex } from "./util";

const recKey = (grantId: string, t: string) => `${KV_NS}:mcp_consent:${grantId}:${t}`;
const usedKey = (grantId: string, t: string) => `${KV_NS}:mcp_consent_used:${grantId}:${t}`;
const approvalKey = (id: string) => `${KV_NS}:mcp_approval:${id}`;

/** Largest intent we store and show; the library refuses bigger ones too. */
export const MAX_INTENT_CHARS = 16_384;
/** New approval links per connection per 10 minutes (bounds KV use). */
const APPROVALS_PER_WINDOW = 30;

/** Largest stored call; its intent is capped at MAX_INTENT_CHARS. */
const MAX_CALL_CHARS = 32_768;

export interface ApprovalHandle {
  grantId: string;
  token: string;
  /** What Approve runs. Kept only until it is approved. */
  call?: StoredCall;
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

const consentStore = (grantId: string): Pick<RemoteConsentBackend, "get" | "requireApproval"> => ({
  requireApproval: true,
  async get(token) {
    return (await kv.get<RemoteConsentRecord>(recKey(grantId, token))) ?? null;
  },
});

/** For the endpoint: stores requests, never runs one. `refuse` can turn one down first. */
export function consentBackendFor(grantId: string, call: StoredCall | null, refuse?: (intentHash: string) => Promise<boolean>): RemoteConsentBackend {
  return {
    ...consentStore(grantId),
    async put(token, record, ttlSec) {
      // Fail closed (the tool then sends nothing): unreadable intents never get a link.
      if (!intentIsIntact(record)) throw new Error("intent missing, too large or not matching its hash");
      if (!call || JSON.stringify(call).length > MAX_CALL_CHARS) throw new Error("no single call to store, or it is too large");
      if (await refuse?.(record.intentHash)) throw new Error("refused");
      if (!(await rateLimit(grantId, rl("approval-new"), APPROVALS_PER_WINDOW, 600))) {
        throw new Error("too many pending approvals for this connection");
      }
      const approvalId = "ap_" + randomToken(16);
      const approvalUrl = `${OAUTH_ISSUER}/oauth/approve/${approvalId}`;
      await kv.set(approvalKey(approvalId), { grantId, token, call } satisfies ApprovalHandle, { ex: ttlSec });
      await kv.set(recKey(grantId, token), { ...record, approvalUrl }, { ex: ttlSec });
      return { approvalUrl };
    },
    claim: async () => false,
  };
}

/** For the approval page: runs one approved request, never makes a new one. */
export function runBackendFor(grantId: string, onClaim: () => void): RemoteConsentBackend {
  return {
    ...consentStore(grantId),
    async put() {
      throw new Error("this request can't be prepared again here");
    },
    async claim(token, ttlSec) {
      // Last step before paying: the app may have been disconnected, or its
      // 90 days may have ended, since the page was opened.
      if (!(await getLiveGrant(grantId))) return false;
      const won = (await kv.set(usedKey(grantId, token), 1, { nx: true, ex: ttlSec })) === "OK";
      if (won) onClaim();
      return won;
    },
  };
}

// ── host side of the approval page ──────────────────────────────────────

export async function getHandle(approvalId: unknown): Promise<ApprovalHandle | null> {
  if (typeof approvalId !== "string" || !/^ap_[A-Za-z0-9_-]{22}$/.test(approvalId)) return null;
  const handle = await kv.get<ApprovalHandle>(approvalKey(approvalId));
  return handle && typeof handle.grantId === "string" && typeof handle.token === "string" ? handle : null;
}

export const getRecord = (handle: ApprovalHandle) => kv.get<RemoteConsentRecord>(recKey(handle.grantId, handle.token));

/** Keeps the id (without the call) so the result can still be looked up. */
export const keepHandle = (approvalId: string, handle: ApprovalHandle, ttlSec: number) =>
  kv.set(approvalKey(approvalId), { grantId: handle.grantId, token: handle.token } satisfies ApprovalHandle, { ex: ttlSec });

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
