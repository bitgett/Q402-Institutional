import { describe, expect, it } from "vitest";
import { fromRaw, intentView } from "@/app/lib/oauth/intent-view";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const text = (j: unknown) => {
  const v = intentView(JSON.stringify(j));
  return v ? [v.title, ...v.rows.map(r => `${r.label}: ${r.value}`)].join("\n") : null;
};

describe("intent view (approval page)", () => {
  it("fromRaw keeps exact decimals", () => {
    expect(fromRaw("25000000", 6)).toBe("25");
    expect(fromRaw("1500000", 6)).toBe("1.5");
    expect(fromRaw("1", 6)).toBe("0.000001");
    expect(fromRaw("123456789012345678901", 18)).toBe("123.456789012345678901");
  });

  it("canonical intents store numbers as strings; splits still render with leg amounts", () => {
    const t = text({ t: "pay", chain: "bnb", to: A, amount: "100", token: "USDT", rail: "q402", wm: "agentic-server", wid: "", ks: "auto", splits: [{ r: B, bps: "9900" }, { r: A, bps: "100" }] });
    expect(t).toContain(`${A} is NOT paid directly`);
    expect(t).toContain(`${B} receives 99 USDT`);
    expect(t).toContain(`${A} receives 1 USDT`);
  });

  it("splits that don't add up to 100% can't be approved", () => {
    expect(text({ t: "pay", chain: "bnb", to: A, amount: "1", token: "USDT", wid: "", splits: [{ r: B, bps: "5000" }] })).toBeNull();
  });

  it("bridge amounts show in USDC, and a mismatched readable copy is refused", () => {
    const base = { t: "bridge", src: "eth", dst: "avax", amount: "25000000000", feeToken: "native", maxFeeRaw: "2000000000000000", wid: "" };
    expect(text({ ...base, usdc: "25000" })).toContain("Bridge 25000 USDC from Ethereum to Avalanche");
    expect(text({ ...base, usdc: "25" })).toBeNull();
  });

  it("stake max names the cap and the lock", () => {
    const t = text({ t: "q-stake", amount: "max", stakeType: "3", walletId: null, cap: "1200.5" });
    expect(t).toContain("all your Q, up to 1200.5 Q");
    expect(t).toContain("180-day lock");
  });

  it("free text never reaches the page as an address or wallet", () => {
    expect(text({ t: "pay", chain: "bnb", to: "your own wallet", amount: "1", token: "USDT", wid: "" })).toBeNull();
    expect(text({ t: "pay", chain: "bnb", to: A, amount: "1", token: "USDT", wid: "safe - approve" })).toBeNull();
    expect(text({ t: "pay", chain: "bnb", to: A, amount: "1", token: "USDT", wid: "", ragent: "trusted agent" })).toBeNull();
  });

  it("unknown actions and bad JSON can't be approved", () => {
    expect(text({ t: "escrow-release", id: "x" })).toBeNull();
    expect(intentView("not json")).toBeNull();
    expect(intentView("[1,2]")).toBeNull();
  });
});

describe("intent view (audit round 4)", () => {
  it("a single 100% split leg to the recipient reads as a normal payment", () => {
    const t = text({ t: "pay", chain: "bnb", to: A, amount: "5", token: "USDT", wid: "", splits: [{ r: A, bps: "10000" }] });
    expect(t).not.toContain("NOT paid directly");
    expect(t).toContain(`To: ${A}`);
  });
  it("shares past 6 decimals are marked as approximate", () => {
    const t = text({ t: "pay", chain: "bnb", to: A, amount: "1", token: "USDT", wid: "", splits: [{ r: B, bps: "3333" }, { r: A, bps: "6667" }] });
    expect(t).toContain(`${B} receives 0.3333 USDT`);
    const u = text({ t: "pay", chain: "bnb", to: A, amount: "0.000001", token: "USDT", wid: "", splits: [{ r: B, bps: "3333" }, { r: A, bps: "6667" }] });
    expect(u).toContain("receives about");
  });
  it("agent ids with chain prefixes are shown", () => {
    expect(text({ t: "pay", chain: "bnb", to: A, amount: "1", token: "USDT", wid: "", ragent: "eip155:56:12345" })).toContain("eip155:56:12345");
  });
});

describe("bridge fee limit", () => {
  const base = { t: "bridge", src: "eth", dst: "avax", amount: "1000000", usdc: "1", feeToken: "LINK", wid: "" };
  it("shows the most the fee can be, and can't be approved without it", () => {
    expect(text({ ...base, maxFeeRaw: "250000000000000000" })).toContain("Fee, at most: 0.25 LINK");
    expect(text({ ...base, maxFeeRaw: null })).toBeNull();
    expect(text({ t: "oft", src: "eth", dst: "arbitrum", amount: "1000000", usdt0: "1", wid: "" })).toBeNull();
  });
});
