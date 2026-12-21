/** A send is only "failed" when the node said no, or was never reached. */
import { describe, expect, it, vi } from "vitest";
import { keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { nodeRefused, rememberSigned, sendOnce, type Signed } from "@/app/lib/send-once";

const err = (o: object, message = "x") => Object.assign(new Error(message), o);

describe("nodeRefused", () => {
  it.each<[string, unknown, boolean]>([
    ["a JSON-RPC refusal, nested", err({ cause: err({ cause: err({ code: -32000 }, "insufficient funds") }) }), true],
    ["the ethers shape of it", err({ code: "UNKNOWN_ERROR", error: { code: -32000, message: "nonce too low" } }), true],
    ["429", err({ status: 429 }), true],
    ["429 after ethers' own retries", err({ code: "SERVER_ERROR", response: { statusCode: 599 } }, "server response 599 CLIENT ESCALATED SERVER ERROR (429 Too Many Requests; exceeded maximum retry limit)"), true],
    ["nothing listening", err({ cause: err({ cause: { code: "ECONNREFUSED" } }) }), true],
    ["DNS, in a list", err({ cause: { errors: [{ code: "ENOTFOUND" }] } }), true],
    ["502 from a gateway", err({ status: 502 }), false],
    ["408", err({ status: 408 }), false],
    ["our own timeout", err({ name: "TimeoutError" }, "The request took too long to respond"), false],
    ["a dropped connection", err({ cause: { code: "ECONNRESET" } }), false],
    ["a JSON-RPC error that is really a timeout", err({ code: -32000 }, "request timed out"), false],
    ["an internal error on the way", err({ code: -32603 }, "Internal error"), false],
    ["a gateway's own error", err({ code: -32000 }, "upstream unavailable, please retry"), false],
    ["another one", err({ code: 19 }, "Temporary internal error. Please retry"), false],
    ["too many requests, as JSON-RPC", err({ code: -32005 }, "slow down"), true],
    ["viem: the reason, not the request in its message", err({ code: -32000, details: "bad gateway" }, "RPC Request failed. Request body: invalid"), false],
    ...["nonce too low", "nonce too high", "transaction underpriced", "replacement transaction underpriced", "intrinsic gas too low", "exceeds block gas limit",
      "insufficient funds for gas * price + value", "max fee per gas less than block base fee", "transaction type not supported", "invalid sender", "OldNonce",
      "tx fee (2.00 ether) exceeds the configured cap (1.00 ether)", "in-flight transaction limit reached for delegated accounts", "authority already reserved"]
      .map((m): [string, unknown, boolean] => [m, err({ cause: err({ code: -32000 }, m) }), true]),
    ["not an error at all", undefined, false],
  ])("%s", (_n, e, want) => expect(nodeRefused(e)).toBe(want));

  it("a loop in the causes ends", () => {
    const e = err({}); (e as { cause?: unknown }).cause = e;
    expect(nodeRefused(e)).toBe(false);
  });
});

describe("sendOnce", () => {
  const setup = () => {
    const signed: Signed = {};
    const account = rememberSigned(privateKeyToAccount(generatePrivateKey()), signed);
    const sign = () => account.signTransaction({ type: "eip1559", chainId: 56, nonce: 1, gas: 21_000n, maxFeePerGas: 1n, to: account.address });
    return { signed, sign, again: vi.fn(async (_method: string, _params: [`0x${string}`]) => null as unknown) };
  };

  it("no answer: the same bytes again, and the hash they have", async () => {
    const { signed, sign, again } = setup();
    let raw = "0x" as `0x${string}`;
    const hash = await sendOnce(signed, async () => { raw = await sign() as `0x${string}`; throw err({ status: 502 }); }, again);
    expect(hash).toBe(keccak256(raw));
    expect(again.mock.calls).toEqual([["eth_sendRawTransaction", [raw]]]);
  });
  it("already known: it is out, nothing more to send", async () => {
    const { signed, sign, again } = setup();
    expect(await sendOnce(signed, async () => { await sign(); throw err({ code: -32000 }, "already known"); }, again)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(again).not.toHaveBeenCalled();
  });
  it("refused, or failed before signing: the error comes through", async () => {
    const { signed, sign, again } = setup();
    await expect(sendOnce(signed, async () => { await sign(); throw err({ code: -32000 }, "nonce too low"); }, again)).rejects.toThrow("nonce too low");
    // An earlier signature must not be mistaken for this attempt's.
    again.mockClear();
    await expect(sendOnce(signed, async () => { throw err({ status: 502 }, "fee lookup failed"); }, again)).rejects.toThrow("fee lookup failed");
    expect(again).not.toHaveBeenCalled();
  });
  it("nonce too low because this very transaction was just mined: it is out", async () => {
    const { signed, sign, again } = setup();
    again.mockResolvedValue({ status: "0x1" });
    expect(await sendOnce(signed, async () => { await sign(); throw err({ code: -32000 }, "nonce too low"); }, again)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(again.mock.calls.map(c => c[0])).toEqual(["eth_getTransactionReceipt"]);
  });
  it("a failing second send doesn't matter", async () => {
    const { signed, sign } = setup();
    expect(await sendOnce(signed, async () => { await sign(); throw err({ status: 503 }); }, async () => { throw new Error("down"); })).toMatch(/^0x/);
  });
});
