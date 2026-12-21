/**
 * Runs an approved request, once, from the approval page.
 *
 * It is the app's own stored call, sent through the same MCP library with the
 * approval's token: the library checks again that the call still matches the
 * approved intent, account and wallet, and claims the token before it pays.
 * The result is kept a day so the page and the app can both read it.
 */
import { kv } from "@vercel/kv";
import { handleRemoteMcpRequest, type RemoteConsentRecord } from "@quackai/q402-mcp/remote";
import { getFallbackRpcs } from "@/app/lib/relayer";
import { KV_NS, MCP_RESOURCE, OAUTH_ISSUER } from "./config";
import { keepHandle, markApproved, runBackendFor, type ApprovalHandle } from "./mcp-consent";
import type { StoredCall } from "./mcp-scope";

export interface Run {
  /**
   * unsure = it may have gone through; partial = some of it did; repeat = Q402
   * answered with an identical request that ran earlier, so nothing new was sent.
   */
  state: "running" | "sent" | "partial" | "repeat" | "unsure" | "failed";
  at: number;
  title: string;
  chain: string | null;
  tx: string[];
  receiptId: string | null;
  message: string | null;
}

type Outcome = Pick<Run, "state" | "tx" | "receiptId" | "message">;

const RUN_TTL_SEC = 24 * 60 * 60;
/** The same request again within this time gets the first one's result; /send does the same. */
const REPEAT_TTL_SEC = 30 * 60;
/** Longer than the page may take (maxDuration): the run was cut off. */
const STALE_MS = 6 * 60 * 1000;
/** The library burns a token used within 2 s of being made. */
const MIN_AGE_MS = 2_100;
/** A chain's clock and ours may differ this much. */
const CLOCK_SLACK_MS = 60_000;

const runKey = (approvalId: string) => `${KV_NS}:mcp_run:${approvalId}`;
const ranKey = (grantId: string, intentHash: string) => `${KV_NS}:mcp_ran:${grantId}:${intentHash}`;

export async function getRun(approvalId: string): Promise<Run | null> {
  const run = await kv.get<Run>(runKey(approvalId));
  return run?.state === "running" && Date.now() - run.at > STALE_MS ? { ...run, state: "unsure" } : run ?? null;
}

/** The run of this exact request in the last minutes, if there was one. */
export async function recentRun(grantId: string, intentHash: string): Promise<Run | null> {
  const id = await kv.get<string>(ranKey(grantId, intentHash));
  return id ? getRun(id) : null;
}

/** null = the request expired before it could be approved. */
export async function runApproved(id: string, handle: ApprovalHandle, call: StoredCall, record: RemoteConsentRecord, values: Record<string, string>, title: string): Promise<Run | null> {
  const intent = JSON.parse(record.intent ?? "{}") as Json;
  // Staking is on BNB Chain only, so its intent names no chain.
  const chain = intent.chain ?? intent.src ?? (/stake$/.test(call.name) ? "bnb" : null);
  const start: Run = { state: "running", at: Date.now(), title, chain: typeof chain === "string" ? chain : null, tx: [], receiptId: null, message: null };
  // One page wins, even with Approve pressed twice.
  if ((await kv.set(runKey(id), start, { nx: true, ex: RUN_TTL_SEC })) !== "OK") return getRun(id);
  let claimed = false;
  let out: Outcome;
  try {
    if (!(await markApproved(handle, record))) {
      await kv.del(runKey(id));
      return null;
    }
    await keepHandle(id, handle, RUN_TTL_SEC);
    await kv.set(ranKey(handle.grantId, record.intentHash), id, { ex: REPEAT_TTL_SEC });
    const young = MIN_AGE_MS - (Date.now() - Date.parse(record.issuedAt));
    if (young > 0) await new Promise(r => setTimeout(r, Math.min(young, MIN_AGE_MS)));
    const res = await handleRemoteMcpRequest(
      new Request(MCP_RESOURCE, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: call.name, arguments: { ...call.args, confirm: true, consentToken: handle.token } },
        }),
      }),
      { values, backends: { consent: runBackendFor(handle.grantId, () => { claimed = true; }) }, relayBaseUrl: `${OAUTH_ISSUER}/api` },
    );
    out = readOutcome(call.name, ((await res.json()) as { result?: unknown }).result, claimed);
    // Q402 answers an identical request with the first one's transactions.
    if ((out.state === "sent" || out.state === "partial") && start.chain) {
      const mined = await minedAt(start.chain, out.tx[0]!);
      if (mined !== null && mined < start.at - CLOCK_SLACK_MS) {
        out = { ...out, state: "repeat", message: `The earlier one ran on ${new Date(mined).toISOString().slice(0, 16).replace("T", " ")} UTC.` };
      }
    }
  } catch (e) {
    console.error("[mcp-run]", id, claimed ? "after" : "before", "claim:", e instanceof Error ? e.message : e);
    out = { state: claimed ? "unsure" : "failed", tx: [], receiptId: null, message: null };
  }
  const run: Run = { ...start, ...out };
  // The money has moved or not by now: a storage error must not hide that.
  await kv.set(runKey(id), run, { ex: RUN_TTL_SEC }).catch(e => console.error("[mcp-run]", id, "result not stored:", e));
  if (run.state === "failed") await kv.del(ranKey(handle.grantId, record.intentHash)).catch(() => {});
  return run;
}

/** When a transaction was mined, or null when the chain didn't say in time. */
async function minedAt(chain: string, hash: string): Promise<number | null> {
  for (const url of getFallbackRpcs(chain).slice(0, 2)) {
    const ask = async (method: string, params: unknown[]) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(4_000),
        cache: "no-store",
      });
      return ((await r.json()) as { result?: Json | null }).result ?? null;
    };
    try {
      const tx = await ask("eth_getTransactionByHash", [hash]);
      const block = tx?.blockNumber ? await ask("eth_getBlockByNumber", [tx.blockNumber, false]) : null;
      const seconds = block ? Number(block.timestamp) : NaN;
      if (seconds > 0) return seconds * 1000;
    } catch { /* try the next one */ }
  }
  return null;
}

const HASH = /^0x[0-9a-fA-F]{64}$/;
const RECEIPT = /^rct_[0-9a-f]{24}$/;
const PARTIAL = /"partial":\s*true|"status":\s*"partial(_failure|_uncertain)?"/;
const UNCERTAIN = /"status":\s*"(\w*uncertain|unconfirmed|processing)"/;
const UNSURE = /"unconfirmed":\s*true|"pending":\s*true|"outcomeUnknown"/;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** Every value stored under `key`, at any depth. */
function under(key: string, v: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(v)) for (const x of v) under(key, x, found);
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (k === key) found.push(x); under(key, x, found); }
  return found;
}

/** What a tool's answer says happened. When in doubt, neither "sent" nor "failed". */
export function readOutcome(tool: string, result: unknown, claimed: boolean): Outcome {
  const r = isObj(result) ? result : {};
  const texts = (Array.isArray(r.content) ? r.content : []).map(c => (isObj(c) && typeof c.text === "string" ? c.text : "")).filter(Boolean);
  const objs = texts.flatMap(t => { try { const o: unknown = JSON.parse(t); return isObj(o) ? [o] : []; } catch { return []; } });
  const flat = objs.map(o => (isObj(o.result) ? { ...o, ...o.result } : o)) as Json[];
  const message = said(objs, texts);
  // Not claimed: nothing ran. Sandbox: a made-up answer, hashes included.
  if (!claimed || flat.some(o => o.sandbox === true)) return { state: "failed", tx: [], receiptId: null, message };

  const tx = [...new Set(under("txHash", objs).filter((h): h is string => typeof h === "string" && HASH.test(h)))].slice(0, 20);
  const receiptId = under("receiptId", objs).find((x): x is string => typeof x === "string" && RECEIPT.test(x)) ?? null;
  const state = stateOf(tool, r.isError === true, flat, texts.join("\n"));
  // Every real success has a transaction. Without one it is held or still running.
  const sure = (state !== "sent" && state !== "partial") || tx.length > 0;
  return { state: sure ? state : "unsure", tx, receiptId, message: state === "sent" ? null : message };
}

function stateOf(tool: string, isError: boolean, flat: Json[], all: string): Run["state"] {
  const unstake = flat.find(o => o.action === "unstake" && typeof o.settled === "number");
  if (unstake) return unstake.settled === unstake.total ? "sent" : unstake.settled ? "partial" : UNCERTAIN.test(all) ? "unsure" : "failed";
  // A queued withdrawal is "pending" by design: the request itself is on chain.
  if (!isError && flat.some(o => o.action === "yield_withdraw_request")) return "sent";
  if (PARTIAL.test(all)) return "partial";
  if (UNSURE.test(all) || UNCERTAIN.test(all)) return "unsure";
  if (/^q402_(pay|batch_pay|request_pay)$/.test(tool)) return isError ? "unsure" : flat.some(o => o.success === true || o.ok === true) ? "sent" : "failed";
  // The other tools answer with an error text; only a refusal (4xx) is a sure no.
  if (!isError && flat.length > 0 && !flat.some(o => o.success === false)) return "sent";
  return /HTTP 4\d\d|"httpStatus":\s*4\d\d/.test(all) ? "failed" : "unsure";
}

/** The tool's own words about a problem, short and without keys. */
function said(objs: Json[], texts: string[]): string | null {
  const guard = under("guardsApplied", objs).flat().find((g): g is string => typeof g === "string" && g.startsWith("server_message="))?.slice(15);
  const text = guard ?? [...under("message", objs), ...under("error", objs), ...under("setupHint", objs)].find((x): x is string => typeof x === "string" && !!x) ?? texts.find(t => !/^\s*[{[]/.test(t));
  return text ? text.replace(/q402_(live|test)_\w+/g, "(key)").slice(0, 300) : null;
}
