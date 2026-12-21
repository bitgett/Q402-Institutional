/**
 * Sending a transaction when the node's answer can get lost.
 *
 * A node can accept a transaction and still not answer (timeout, dropped
 * connection, gateway 5xx). Reported as "failed", the caller signs the payment
 * again and it is paid twice. The hash is known as soon as the transaction is
 * signed, so remember it, and only call a send failed when the node said no or
 * was never reached.
 */
import { ethers } from "ethers";
import { keccak256, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";

/** The last transaction this account signed. One per settlement, never shared. */
export interface Signed { raw?: Hex }

/** The same account; it notes each transaction it signs. */
export function rememberSigned(account: PrivateKeyAccount, signed: Signed): PrivateKeyAccount {
  const signTransaction = (async (tx, options) => (signed.raw = await account.signTransaction(tx, options) as Hex)) as PrivateKeyAccount["signTransaction"];
  return { ...account, signTransaction };
}

/** The ethers version of the above. */
export class RememberingWallet extends ethers.Wallet {
  constructor(key: string, provider: ethers.Provider, private readonly signed: Signed) {
    super(key, provider);
  }
  async signTransaction(tx: ethers.TransactionRequest): Promise<string> {
    return (this.signed.raw = await super.signTransaction(tx) as Hex);
  }
}

const NOT_REACHED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);
/** The node already has this exact transaction. */
const HAS_IT = /already known|known transaction|already in mempool/i;
/** JSON-RPC codes for "you may not ask that" and "too many requests". */
const REFUSED_CODES = new Set([-32600, -32601, -32602, -32005, -32007, 429]);
/** What nodes say when they don't take a transaction (geth, erigon, nethermind, reth). */
const REFUSED = /insufficient|underpriced|too (low|high|large|many)|exceed|limit reached|invalid|not supported|unsupported|below|less than|higher than|overflow|oversized|replay-protected|already (been used|reserved)|OldNonce|NonceGap|FeeToo/i;
const NO_ANSWER = /timed?[ -]?out|deadline exceeded/i;
/** ethers after a few 429s; it reports them as its own status 599. */
const THROTTLED = /exceeded maximum retry limit/;

/** The node's own words. viem's message also holds the request, so prefer its details. */
const reason = (e: Record<string, unknown>): string => String(e.details || e.message || "");

/** True when the node said no, or was never reached: nothing went out. */
export function nodeRefused(error: unknown): boolean {
  const queue: unknown[] = [error];
  for (let i = 0; i < queue.length && i < 40; i++) {
    const e = queue[i] as Record<string, unknown> | null | undefined;
    if (!e || typeof e !== "object") continue;
    const { code, status, statusCode, message } = e;
    if (typeof code === "string" && NOT_REACHED.has(code)) return true;
    // A gateway can pass the transaction on and still answer with an error of
    // its own, so a JSON-RPC error only counts with a known reason.
    if (typeof code === "number" && (REFUSED_CODES.has(code) || (REFUSED.test(reason(e)) && !NO_ANSWER.test(reason(e))))) return true;
    const http = Number(statusCode ?? status);
    if ((http >= 400 && http < 500 && http !== 408) || THROTTLED.test(String(message))) return true;
    queue.push(e.cause, e.error, e.info, e.response);
    if (Array.isArray(e.errors)) queue.push(...e.errors);
  }
  return false;
}

/**
 * Send and return the hash. Without a clear answer, send the same bytes once
 * more (same hash, so it can't pay twice) and return the hash: the caller then
 * waits for that receipt and reports what the chain says.
 */
export async function sendOnce(signed: Signed, send: () => Promise<Hex>, again: (raw: Hex) => Promise<unknown>): Promise<Hex> {
  delete signed.raw;
  try {
    return await send();
  } catch (e) {
    const raw = signed.raw as Hex | undefined;
    if (!raw) throw e;
    if (HAS_IT.test(e instanceof Error ? e.message : String(e))) return keccak256(raw);
    if (nodeRefused(e)) throw e;
    void again(raw).catch(() => {});
    return keccak256(raw);
  }
}
