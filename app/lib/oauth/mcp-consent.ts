/**
 * Per-connection consent storage for the remote MCP endpoint (preview →
 * confirm for fund-moving tools). Keys are namespaced by grant, so a token
 * issued in one connection is unknown in every other one. `claim` is
 * SET NX: the same token can never be confirmed twice, even by two requests
 * hitting different serverless instances at the same moment.
 */
import { kv } from "@vercel/kv";
import type { RemoteConsentBackend, RemoteConsentRecord } from "@quackai/q402-mcp/remote";
import { KV_NS } from "./config";

export function consentBackendFor(grantId: string): RemoteConsentBackend {
  const recKey = (t: string) => `${KV_NS}:mcp_consent:${grantId}:${t}`;
  const usedKey = (t: string) => `${KV_NS}:mcp_consent_used:${grantId}:${t}`;
  return {
    async put(token, record, ttlSec) {
      await kv.set(recKey(token), record, { ex: ttlSec });
    },
    async get(token) {
      return (await kv.get<RemoteConsentRecord>(recKey(token))) ?? null;
    },
    async claim(token, ttlSec) {
      const r = await kv.set(usedKey(token), 1, { nx: true, ex: ttlSec });
      return r === "OK";
    },
  };
}
