/**
 * Settlement outcomes against a real EVM (anvil), with the deployed BNB
 * payment contract and USDT bytecode. No real funds: everything runs on a
 * throwaway local chain. Run with QA_CHAIN=1 (needs anvil; ANVIL=path).
 */
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const ON = process.env.QA_CHAIN === "1";
const FAST = 48545, SLOW = 48546, PROXY = 48600;
// Set before relayer.ts reads its config.
vi.hoisted(() => {
  if (process.env.QA_CHAIN !== "1") return;
  process.env.BNB_RPC_URL = "http://127.0.0.1:48600";
  process.env.ETH_RPC_URL = "http://127.0.0.1:48546";
  process.env.BASE_RPC_URL = "http://127.0.0.1:48600";
});
const RELAYER = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // anvil's public test key
vi.mock("@/app/lib/relayer-key", () => ({ loadRelayerKey: () => ({ ok: true, privateKey: RELAYER, address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" }) }));

import { settlePayment, settlePaymentEIP3009, type PayParams } from "@/app/lib/relayer";
import { AGENTIC_CHAINS, signAgenticPayment } from "@/app/lib/agentic-wallet-sign";

const FACILITATOR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`;
const TO = privateKeyToAccount(("0x" + "42".repeat(32)) as `0x${string}`).address;
const BNB = AGENTIC_CHAINS.bnb;
const USDT = BNB.tokens.USDT!.address;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

type Mode = "pass" | "hang" | "drop-answer" | "drop-answer-always" | "refuse-429" | "refuse-rpc" | "accept-then-503" | "has-it" | "nonce-used";
let mode: Mode = "pass";
let sends = 0;
const nodes: ChildProcess[] = [];
let proxy: http.Server;

const rpc = async (port: number, method: string, params: unknown[] = []) => {
  const r = await (await fetch(`http://127.0.0.1:${port}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
};
const real = async (method: string, params: unknown[]) => {
  const r = await (await fetch("https://bsc-dataseed1.binance.org/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  return r.result as string;
};
const balance = async (port: number, who: string) =>
  BigInt(await rpc(port, "eth_call", [{ to: USDT, data: "0x70a08231" + who.slice(2).toLowerCase().padStart(64, "0") }, "latest"]));

/** A funded payer and its signed payment, made by the code that runs in production. */
async function payment(port: number, over: Partial<PayParams> = {}): Promise<PayParams> {
  const privateKey = generatePrivateKey();
  const owner = privateKeyToAccount(privateKey).address;
  const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [owner, 1]));
  await rpc(port, "anvil_setStorageAt", [USDT, slot, ethers.zeroPadValue(ethers.toBeHex(ethers.parseEther("5")), 32)]);
  const s = await signAgenticPayment({ privateKey, expectedOwner: owner, chain: "bnb", token: "USDT", to: TO, amount: "1", facilitator: FACILITATOR, authorizationNonce: 0 });
  return {
    owner, facilitator: FACILITATOR, token: USDT, amount: s.amountRaw, to: TO, nonce: s.nonceUint, deadline: s.deadline,
    witnessSig: s.witnessSig, authorization: s.authorization!, chainKey: "bnb", ...over,
  } as PayParams;
}

describe.skipIf(!ON)("settlement on a real chain", () => {
  beforeAll(async () => {
    for (const [port, extra] of [[FAST, []], [SLOW, ["--no-mining"]]] as const) {
      nodes.push(spawn(process.env.ANVIL ?? "anvil", ["--port", String(port), "--chain-id", "56", "--hardfork", "prague", "--silent", ...extra], { stdio: "ignore" }));
    }
    proxy = http.createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const isSend = body.includes("eth_sendRawTransaction");
      if (isSend) sends++;
      const first = sends === 1;
      if (isSend && mode === "refuse-429") { res.writeHead(429).end("slow down"); return; }
      // ethers sends several calls in one request: answer each of them.
      const say = async (message: string) => {
        const calls = [JSON.parse(body)].flat() as Array<{ id: number; method: string }>;
        const out = await Promise.all(calls.map(async c => c.method === "eth_sendRawTransaction"
          ? { jsonrpc: "2.0", id: c.id, error: { code: -32000, message } }
          : (await fetch(`http://127.0.0.1:${FAST}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c) })).json()));
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(JSON.parse(body)) ? out : out[0]));
      };
      if (isSend && mode === "refuse-rpc") { await say("insufficient funds for gas * price + value"); return; }
      const up = await fetch(`http://127.0.0.1:${FAST}`, { method: "POST", headers: { "content-type": "application/json" }, body });
      const text = await up.text();
      if (isSend && ((mode === "drop-answer" && first) || mode === "drop-answer-always")) { req.socket.destroy(); return; }
      if (isSend && mode === "hang") return; // accepted, but no answer ever comes
      if (isSend && mode === "accept-then-503") { res.writeHead(503).end("busy"); return; }
      if (isSend && mode === "nonce-used") { await say("nonce too low"); return; }
      if (isSend && mode === "has-it") { await say("already known"); return; }
      res.writeHead(200, { "content-type": "application/json" }).end(text);
    }).listen(PROXY, "127.0.0.1");
    const [impl, usdt] = await Promise.all([real("eth_getCode", [BNB.impl, "latest"]), real("eth_getCode", [USDT, "latest"])]);
    expect(impl.length).toBeGreaterThan(1000);
    for (const port of [FAST, SLOW]) {
      for (let i = 0; ; i++) {
        try { await rpc(port, "eth_chainId"); break; } catch (e) { if (i > 60) throw e; await new Promise(r => setTimeout(r, 250)); }
      }
      await rpc(port, "anvil_setCode", [BNB.impl, impl]);
      await rpc(port, "anvil_setCode", [USDT, usdt]);
      await rpc(port, "anvil_setCode", [BASE_USDC, "0x00"]); // accepts any call
    }
  }, 60_000);
  afterAll(() => { proxy?.close(); for (const n of nodes) n.kill(); });

  const run = async (m: Mode, p: PayParams) => {
    mode = m; sends = 0;
    const before = await balance(FAST, TO);
    const r = await settlePayment(p);
    mode = "pass";
    await new Promise(ok => setTimeout(ok, 300));
    return { r, paid: (await balance(FAST, TO)) - before };
  };

  // Its own node, so the 45 s wait runs beside the others.
  let slow: Promise<{ r: Awaited<ReturnType<typeof settlePayment>>; after: bigint }>;
  beforeAll(async () => {
    if (!ON) return;
    slow = (async () => {
      const r = await settlePayment(await payment(SLOW, { chainKey: "eth" }));
      await rpc(SLOW, "anvil_mine", ["0x1"]);
      return { r, after: await balance(SLOW, TO) };
    })();
  });

  it("pays, and says so", async () => {
    const { r, paid } = await run("pass", await payment(FAST));
    expect(r).toMatchObject({ success: true });
    expect(paid).toBe(ethers.parseEther("1"));
  });

  it("a mined revert is an ordinary failure", async () => {
    const p = await payment(FAST);
    const { r, paid } = await run("pass", { ...p, amount: p.amount + 1n });
    expect(r.success).toBe(false);
    expect(r.unconfirmed).toBeUndefined();
    expect(paid).toBe(0n);
  });

  it.each(["refuse-429", "refuse-rpc"] as const)("refused by the node is an ordinary failure (%s)", async m => {
    const { r, paid } = await run(m, await payment(FAST));
    expect(r.success).toBe(false);
    expect(r.unconfirmed).toBeUndefined();
    expect(sends).toBe(1);
    expect(paid).toBe(0n);
  }, 30_000);

  it.each(["drop-answer", "drop-answer-always", "accept-then-503", "has-it", "nonce-used", "hang"] as const)("sent, but the node's answer is lost (%s): paid once, and reported as paid", async m => {
    const { r, paid } = await run(m, await payment(FAST));
    expect(paid).toBe(ethers.parseEther("1"));
    expect(r).toMatchObject({ success: true });
    expect((await rpc(FAST, "eth_getTransactionReceipt", [r.txHash])).status).toBe("0x1");
  }, 30_000);

  it.each(["pass", "drop-answer-always", "accept-then-503", "has-it", "nonce-used", "refuse-429", "refuse-rpc", "hang"] as const)("the EIP-3009 rail too (%s)", async m => {
    mode = m; sends = 0;
    const r = await settlePaymentEIP3009({ from: FACILITATOR, to: TO, amount: 1n, validAfter: 0n, validBefore: 9999999999n, nonce: ("0x" + "77".repeat(32)) as `0x${string}`, sig: await new ethers.Wallet(RELAYER).signMessage("x") as `0x${string}`, chainKey: "base", token: "USDC" } as Parameters<typeof settlePaymentEIP3009>[0]);
    mode = "pass";
    expect(r.success, JSON.stringify(r.error)).toBe(!m.startsWith("refuse"));
    expect(r.unconfirmed).toBeUndefined();
  }, 30_000);

  it("not mined in time: unconfirmed with the hash, and it can still settle", async () => {
    const { r, after } = await slow;
    expect(r).toMatchObject({ success: false, unconfirmed: true });
    expect(r.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(after).toBe(ethers.parseEther("1"));
  }, 70_000);
});
