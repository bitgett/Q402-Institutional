/**
 * builder-code-attribution.test.ts
 *
 * Tests for Q402_BUILDER_CODE onchain attribution:
 *
 *   6b — agent-trust seller route: builderCode present in x402 payment requirements
 *        when Q402_BUILDER_CODE env is set; absent when unset.
 *
 *   6c — relayer ERC-8021 suffix: buildErc8021Suffix encoding is correct;
 *        suffix is appended to Base tx calldata when env is set; not on other chains;
 *        not when env is unset.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ── 6c: buildErc8021Suffix (pure function, no mocks needed) ──────────────────
//
// Correct ERC-8021 Schema 2 wire format (parsed from END of calldata):
//   [CBOR({"s":code})][cborLen 2-byte BE][0x02 schemaId][16-byte marker]
// The 16-byte marker 0x80218021... MUST be the FINAL bytes.

describe("buildErc8021Suffix", () => {
  it("is exported from relayer.ts", async () => {
    const mod = await import("@/app/lib/relayer");
    expect(typeof mod.buildErc8021Suffix).toBe("function");
  });

  it("produces the correct Schema 2 hex for bc_fu2v7kgf", async () => {
    const { buildErc8021Suffix } = await import("@/app/lib/relayer");
    const suffix = buildErc8021Suffix("bc_fu2v7kgf");
    // CBOR({"s":"bc_fu2v7kgf"}): a1 61 73 6b 62 63 5f 66 75 32 76 37 6b 67 66 (15 bytes)
    // cborLen 2-byte BE: 00 0f
    // schemaId 1 byte: 02
    // ERC-8021 marker 16 bytes: 80218021802180218021802180218021
    expect(suffix).toBe(
      "0xa161736b62635f66753276376b6766000f0280218021802180218021802180218021",
    );
  });

  it("ends with the 16-byte ERC-8021 magic marker (marker LAST)", async () => {
    const { buildErc8021Suffix } = await import("@/app/lib/relayer");
    const suffix = buildErc8021Suffix("test_code");
    expect(suffix.toLowerCase()).toMatch(/80218021802180218021802180218021$/);
  });

  it("byte immediately before the marker is schemaId 0x02", async () => {
    const { buildErc8021Suffix } = await import("@/app/lib/relayer");
    const suffix = buildErc8021Suffix("test_code");
    // Last 16 bytes = marker (32 hex chars), byte before that = schemaId
    const schemaHex = suffix.slice(suffix.length - 32 - 2, suffix.length - 32);
    expect(schemaHex).toBe("02");
  });

  it("CBOR payload decodes to the correct map structure for abc", async () => {
    const { buildErc8021Suffix } = await import("@/app/lib/relayer");
    const suffix = buildErc8021Suffix("abc");
    const bytes = Buffer.from(suffix.slice(2), "hex");
    // Marker is last 16 bytes; schemaId is byte -17; cborLen is bytes -19..-18
    const markerOffset = bytes.length - 16;
    const schemaId = bytes[markerOffset - 1];
    const cborLen = bytes.readUInt16BE(markerOffset - 3);
    const cborStart = markerOffset - 3 - cborLen;
    const cbor = bytes.subarray(cborStart, cborStart + cborLen);

    expect(schemaId).toBe(0x02);
    // CBOR: 0xa1 (map 1) + 0x61 0x73 (key "s") + 0x63 (str len 3) + "abc"
    expect(Buffer.from(cbor).toString("hex")).toBe("a16173636162 63".replace(/\s/g, ""));
    expect(cborLen).toBe(7); // a1 61 73 63 + 3 bytes = 7
  });

  it("total byte length is cbor_len + 2 (cborLen field) + 1 (schemaId) + 16 (marker)", async () => {
    const { buildErc8021Suffix } = await import("@/app/lib/relayer");
    const code = "bc_fu2v7kgf"; // 11 UTF-8 bytes
    const suffix = buildErc8021Suffix(code);
    const bytes = Buffer.from(suffix.slice(2), "hex");
    // CBOR for {"s": 11-char string}: 0xa1 + 0x61 0x73 + (0x60+11) + 11 bytes = 15 bytes
    const expectedCborLen = 4 + 11; // map head + "s" key + str head + code
    const expectedTotal = expectedCborLen + 2 + 1 + 16;
    expect(bytes.length).toBe(expectedTotal); // 15 + 2 + 1 + 16 = 34
  });
});

// ── 6b: x402 payment requirements include builderCode when env is set ─────────

describe("6b: agent-trust seller route — builderCode in payment requirements", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("builderCode falls back to bc_fu2v7kgf when Q402_BUILDER_CODE is unset", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "");
    const { buildAgentTrustChallenge } = await import("@/app/lib/x402-agent-trust");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost/api/x402/agent-trust/0x1234");
    const res = buildAgentTrustChallenge("0x1234", req);
    const body = await res.json();
    expect(body.accepts[0].builderCode).toBe("bc_fu2v7kgf");
    vi.unstubAllEnvs();
  });

  it("builderCode is present in challenge when Q402_BUILDER_CODE is set", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "bc_fu2v7kgf");
    const { buildAgentTrustChallenge } = await import("@/app/lib/x402-agent-trust");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost/api/x402/agent-trust/0x1234");
    const res = buildAgentTrustChallenge("0x1234", req);
    const body = await res.json();
    expect(body.accepts[0].builderCode).toBe("bc_fu2v7kgf");
    vi.unstubAllEnvs();
  });

  it("builderCode is passed to CDP facilitator when Q402_BUILDER_CODE is set", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "bc_fu2v7kgf");
    vi.stubEnv("CDP_API_KEY_ID", "test-key");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto");

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, txHash: "0xtx", payer: "0xpayer" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const { settleViaFacilitator } = await import("@/app/lib/x402-agent-trust");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost/api/x402/agent-trust/0x1234", {
      headers: { "x-payment": "payload" },
    });

    await settleViaFacilitator(req, "0x1234");

    // Find the settle call (second fetch)
    const settleCall = fetchSpy.mock.calls[1];
    const settleBody = JSON.parse((settleCall[1] as RequestInit).body as string) as {
      paymentRequirements: Record<string, unknown>;
    };
    expect(settleBody.paymentRequirements.builderCode).toBe("bc_fu2v7kgf");

    // Also check the verify call (first fetch)
    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string) as {
      paymentRequirements: Record<string, unknown>;
    };
    expect(verifyBody.paymentRequirements.builderCode).toBe("bc_fu2v7kgf");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("builderCode falls back to bc_fu2v7kgf in CDP calls when Q402_BUILDER_CODE is unset", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "");
    vi.stubEnv("CDP_API_KEY_ID", "test-key");
    vi.stubEnv("CDP_API_KEY_SECRET", "test-secret");
    vi.stubEnv("X402_PAYTO_ADDRESS", "0xpayto");

    vi.doMock("@coinbase/cdp-sdk/auth", () => ({
      generateJwt: vi.fn(async () => "mocked.jwt"),
    }));

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ isValid: true, payer: "0xpayer", invalidReason: null }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, txHash: "0xtx", payer: "0xpayer" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const { settleViaFacilitator } = await import("@/app/lib/x402-agent-trust");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost/api/x402/agent-trust/0x1234", {
      headers: { "x-payment": "payload" },
    });

    await settleViaFacilitator(req, "0x1234");

    const verifyBody = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string) as {
      paymentRequirements: Record<string, unknown>;
    };
    expect(verifyBody.paymentRequirements.builderCode).toBe("bc_fu2v7kgf");

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("invalid Q402_BUILDER_CODE (uppercase) falls back to bc_fu2v7kgf in challenge", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "BC_FU2V7KGF"); // uppercase, invalid
    const { buildAgentTrustChallenge } = await import("@/app/lib/x402-agent-trust");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost/api/x402/agent-trust/0x1234");
    const res = buildAgentTrustChallenge("0x1234", req);
    const body = await res.json();
    expect(body.accepts[0].builderCode).toBe("bc_fu2v7kgf");
    vi.unstubAllEnvs();
  });
});

// ── 6c: relayer ERC-8021 suffix appended on Base only ────────────────────────

describe("6c: relayer — ERC-8021 suffix on Base transactions", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("settlePayment appends ERC-8021 suffix to calldata on Base when builder code is set", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "bc_fu2v7kgf");
    vi.stubEnv("RELAYER_PRIVATE_KEY", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

    vi.doMock("@/app/lib/chain-status", () => ({
      isChainDisabled: () => false,
    }));
    vi.doMock("@/app/lib/relayer-key", () => ({
      loadRelayerKey: vi.fn(() => ({
        ok: true,
        privateKey: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
        address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      })),
    }));

    // Capture what sendTransaction receives
    let capturedTxData: string | undefined;
    vi.doMock("viem", async (importOriginal) => {
      const orig = await importOriginal<typeof import("viem")>();
      return {
        ...orig,
        createWalletClient: vi.fn(() => ({
          sendTransaction: vi.fn(async (tx: { data?: string }) => {
            capturedTxData = tx.data;
            return "0xdeadbeef" as `0x${string}`;
          }),
        })),
        createPublicClient: vi.fn(() => ({
          waitForTransactionReceipt: vi.fn(async () => ({
            status: "success",
            gasUsed: 100000n,
            effectiveGasPrice: 1000000000n,
            blockNumber: 1000n,
          })),
        })),
        encodeFunctionData: orig.encodeFunctionData,
        formatEther: orig.formatEther,
      };
    });

    const { settlePayment, buildErc8021Suffix } = await import("@/app/lib/relayer");
    const suffix = buildErc8021Suffix("bc_fu2v7kgf");

    await settlePayment({
      owner: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      facilitator: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      amount: 1000000n,
      to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      nonce: 1n,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      witnessSig: ("0x" + "ab".repeat(65)) as `0x${string}`,
      authorization: {
        chainId: 8453,
        address: "0x2fb2B2D110b6c5664e701666B3741240242bf350",
        nonce: 0,
        yParity: 0,
        r: ("0x" + "cd".repeat(32)) as `0x${string}`,
        s: ("0x" + "ef".repeat(32)) as `0x${string}`,
      },
      chainKey: "base",
    });

    expect(capturedTxData).toBeDefined();
    expect(capturedTxData!.toLowerCase().endsWith(suffix.slice(2).toLowerCase())).toBe(true);

    vi.unstubAllEnvs();
  });

  it("settlePayment does NOT append suffix on non-Base chain (bnb)", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "bc_fu2v7kgf");
    vi.stubEnv("RELAYER_PRIVATE_KEY", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

    vi.doMock("@/app/lib/chain-status", () => ({
      isChainDisabled: () => false,
    }));
    vi.doMock("@/app/lib/relayer-key", () => ({
      loadRelayerKey: vi.fn(() => ({
        ok: true,
        privateKey: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
        address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      })),
    }));

    let capturedTxData: string | undefined;
    vi.doMock("viem", async (importOriginal) => {
      const orig = await importOriginal<typeof import("viem")>();
      return {
        ...orig,
        createWalletClient: vi.fn(() => ({
          sendTransaction: vi.fn(async (tx: { data?: string }) => {
            capturedTxData = tx.data;
            return "0xdeadbeef" as `0x${string}`;
          }),
        })),
        createPublicClient: vi.fn(() => ({
          waitForTransactionReceipt: vi.fn(async () => ({
            status: "success",
            gasUsed: 100000n,
            effectiveGasPrice: 1000000000n,
            blockNumber: 1000n,
          })),
        })),
        encodeFunctionData: orig.encodeFunctionData,
        formatEther: orig.formatEther,
      };
    });

    const { settlePayment, buildErc8021Suffix } = await import("@/app/lib/relayer");
    const suffix = buildErc8021Suffix("bc_fu2v7kgf");

    await settlePayment({
      owner: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      facilitator: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      token: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
      amount: 1000000000000000000n,
      to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      nonce: 1n,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      witnessSig: ("0x" + "ab".repeat(65)) as `0x${string}`,
      authorization: {
        chainId: 56,
        address: "0x6cF4aD62C208b6494a55a1494D497713ba013dFa",
        nonce: 0,
        yParity: 0,
        r: ("0x" + "cd".repeat(32)) as `0x${string}`,
        s: ("0x" + "ef".repeat(32)) as `0x${string}`,
      },
      chainKey: "bnb",
    });

    expect(capturedTxData).toBeDefined();
    expect(capturedTxData!.toLowerCase().endsWith(suffix.slice(2).toLowerCase())).toBe(false);

    vi.unstubAllEnvs();
  });

  it("settlePayment does NOT append suffix when Q402_BUILDER_CODE is unset", async () => {
    vi.stubEnv("Q402_BUILDER_CODE", "");
    vi.stubEnv("RELAYER_PRIVATE_KEY", "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

    vi.doMock("@/app/lib/chain-status", () => ({
      isChainDisabled: () => false,
    }));
    vi.doMock("@/app/lib/relayer-key", () => ({
      loadRelayerKey: vi.fn(() => ({
        ok: true,
        privateKey: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
        address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      })),
    }));

    let capturedTxData: string | undefined;
    vi.doMock("viem", async (importOriginal) => {
      const orig = await importOriginal<typeof import("viem")>();
      return {
        ...orig,
        createWalletClient: vi.fn(() => ({
          sendTransaction: vi.fn(async (tx: { data?: string }) => {
            capturedTxData = tx.data;
            return "0xdeadbeef" as `0x${string}`;
          }),
        })),
        createPublicClient: vi.fn(() => ({
          waitForTransactionReceipt: vi.fn(async () => ({
            status: "success",
            gasUsed: 100000n,
            effectiveGasPrice: 1000000000n,
            blockNumber: 1000n,
          })),
        })),
        encodeFunctionData: orig.encodeFunctionData,
        formatEther: orig.formatEther,
      };
    });

    const { settlePayment } = await import("@/app/lib/relayer");

    await settlePayment({
      owner: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      facilitator: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      amount: 1000000n,
      to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      nonce: 1n,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      witnessSig: ("0x" + "ab".repeat(65)) as `0x${string}`,
      authorization: {
        chainId: 8453,
        address: "0x2fb2B2D110b6c5664e701666B3741240242bf350",
        nonce: 0,
        yParity: 0,
        r: ("0x" + "cd".repeat(32)) as `0x${string}`,
        s: ("0x" + "ef".repeat(32)) as `0x${string}`,
      },
      chainKey: "base",
    });

    expect(capturedTxData).toBeDefined();
    // Without a code set, no ERC-8021 magic marker should appear
    expect(capturedTxData!.toLowerCase()).not.toContain("80218021802180218021802180218021");

    vi.unstubAllEnvs();
  });

});

// ── 6c: settlePaymentEIP3009 implementation structure ────────────────────────
// Source-grep tests verify the implementation has the correct conditional
// structure for the Base ERC-8021 path (execution-level test is covered by
// the settlePayment tests above, which use viem and are more mockable).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("6c: settlePaymentEIP3009 — Base ERC-8021 conditional structure", () => {
  const relayerSource = readFileSync(
    resolve(__dirname, "..", "app", "lib", "relayer.ts"),
    "utf8",
  );

  it("has a Q402_BUILDER_CODE && chainKey === base branch in settlePaymentEIP3009", () => {
    expect(relayerSource).toMatch(
      /Q402_BUILDER_CODE\s*&&\s*params\.chainKey\s*===\s*["']base["']/,
    );
  });

  it("uses encodeFunctionData via ethers.Interface for the Base suffix path", () => {
    expect(relayerSource).toMatch(/new ethers\.Interface\(USDC_EIP3009_ABI\)/);
    expect(relayerSource).toMatch(/iface\.encodeFunctionData\(\s*["']transferWithAuthorization["']/);
  });

  it("appends buildErc8021Suffix result to calldata in the Base EIP-3009 branch", () => {
    expect(relayerSource).toMatch(/buildErc8021Suffix\(Q402_BUILDER_CODE\)\.slice\(2\)/);
  });

  it("uses relayer.sendTransaction for the Base suffix path (not contract.transferWithAuthorization)", () => {
    // The Base path goes through sendTransaction; non-Base goes through the usdc Contract.
    // Both patterns must be present in the function.
    expect(relayerSource).toMatch(/relayer\.sendTransaction\(/);
    expect(relayerSource).toMatch(/usdc\.transferWithAuthorization\(/);
  });

  it("non-Base EIP-3009 chains use ethers.Contract.transferWithAuthorization", () => {
    // The else branch (non-Base) should create an ethers.Contract
    expect(relayerSource).toMatch(/new ethers\.Contract\(tokenCfg\.address,\s*USDC_EIP3009_ABI,\s*relayer\)/);
  });
});
