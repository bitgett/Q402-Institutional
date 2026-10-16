/**
 * yield-base-zircuit-drift.test.ts
 *
 * Zircuit deposits settle through Q402PaymentImplementationBASEZircuit, whose
 * composer / vault / OFT / USDC / hub-eid are HARD-CODED (immutable allowlist).
 * The off-chain path resolves the same values from app/lib/yield/zircuit.ts. If
 * either side drifts, every Zircuit op reverts (ComposerNotAllowed / VaultNotAllowed)
 * AFTER the relayer paid gas. This test pins them together, and pins:
 *
 *   - the three Zircuit witness typehash strings byte-for-byte between the signer
 *     (zircuit-sign.ts) and the contract;
 *   - re-delegation safety vs the Morpho impl: same domain, same slot order, a
 *     byte-identical transferWithAuthorization + _recoverSigner (payments made
 *     while delegated here must verify exactly like the Morpho/payment impl);
 *   - the fund-safety shape: sendParam.to is the owner, dstEid is the hub, and
 *     receive() exists (without it the composer's cancel refund reverts the cancel).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ZIRCUIT_BASE_USDC, ZIRCUIT_HUB_EID } from "@/app/lib/yield/zircuit";

const ROOT = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8").replace(/\r\n/g, "\n");

const zSrc = read("contracts/yield/Q402PaymentImplementationBASEZircuit.sol");
const morphoImplSrc = read("contracts/yield/Q402PaymentImplementationBASEv2.sol");
const signSrc = read("app/lib/yield/zircuit-sign.ts");
const manifestSrc = read("contracts.manifest.json");

function grab(re: RegExp, src: string, label: string): string {
  const m = src.match(re);
  if (!m || !m[1]) throw new Error(`drift test could not locate ${label}`);
  return m[1];
}

function eip712TypeString(src: string, typeName: string): string {
  const block = grab(new RegExp(`${typeName}:\\s*\\[([\\s\\S]*?)\\]`), src, `${typeName} field list`);
  const fields = [...block.matchAll(/\{\s*name:\s*"(\w+)",\s*type:\s*"(\w+)"\s*\}/g)].map((mm) => `${mm[2]} ${mm[1]}`);
  return `${typeName}(${fields.join(",")})`;
}

/** Source text of one Solidity function, from its signature to the matching close brace. */
function fnBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`no function ${name}`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}

const addr = (name: string) => grab(new RegExp(`${name}\\s*=\\s*(0x[0-9a-fA-F]{40})`), zSrc, name).toLowerCase();

describe("Base Zircuit yield: off-chain <-> on-chain drift guard", () => {
  it("contract allowlist equals the off-chain Zircuit USDC cluster", () => {
    expect(addr("ZIRCUIT_USDC_COMPOSER")).toBe(ZIRCUIT_BASE_USDC.composer.toLowerCase());
    expect(addr("ZIRCUIT_USDC_VAULT")).toBe(ZIRCUIT_BASE_USDC.vault.toLowerCase());
    expect(addr("ZIRCUIT_USDC_OFT")).toBe(ZIRCUIT_BASE_USDC.oft.toLowerCase());
    expect(grab(/constant\s+USDC\s*=\s*(0x[0-9a-fA-F]{40})/, zSrc, "USDC").toLowerCase()).toBe(ZIRCUIT_BASE_USDC.token.toLowerCase());
    expect(Number(grab(/HUB_EID\s*=\s*(\d+)/, zSrc, "HUB_EID"))).toBe(ZIRCUIT_HUB_EID);
  });

  it("the allowlisted USDC is the manifest's native Base USDC (not bridged USDbC)", () => {
    expect(manifestSrc.toLowerCase()).toContain(ZIRCUIT_BASE_USDC.token.toLowerCase());
    expect(ZIRCUIT_BASE_USDC.token.toLowerCase()).not.toBe("0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca");
  });

  for (const [typeName, expected] of [
    ["ZircuitSupplyAuthorization", "ZircuitSupplyAuthorization(address owner,address facilitator,address composer,address vault,address asset,uint256 amount,uint256 minSharesOut,bytes32 referralCode,uint256 nonce,uint256 deadline)"],
    ["ZircuitRedeemRequestAuthorization", "ZircuitRedeemRequestAuthorization(address owner,address facilitator,address composer,address vault,address asset,uint256 shares,uint256 minAssetsOut,uint256 nonce,uint256 deadline)"],
    ["ZircuitRedeemCancelAuthorization", "ZircuitRedeemCancelAuthorization(address owner,address facilitator,address composer,uint256 requestId,uint256 nonce,uint256 deadline)"],
  ] as const) {
    it(`${typeName} typehash is byte-identical off-chain and on-chain`, () => {
      expect(eip712TypeString(signSrc, typeName)).toBe(expected);
      expect(zSrc).toContain(`"${expected}"`);
    });
  }
});

describe("Base Zircuit impl: re-delegation safety vs the Morpho impl", () => {
  it("shares the Q402 Base domain", () => {
    expect(zSrc).toContain('NAME    = "Q402 Base"');
    expect(zSrc).toContain('VERSION = "1"');
  });

  it("keeps usedNonces at slot 0 and _reentrancyStatus at slot 1", () => {
    const stateDecls = [...zSrc.matchAll(/^\s{4}(mapping\(address => mapping\(uint256 => bool\)\) public usedNonces|uint256 private _reentrancyStatus);/gm)].map((m) => m[1]);
    expect(stateDecls).toEqual([
      "mapping(address => mapping(uint256 => bool)) public usedNonces",
      "uint256 private _reentrancyStatus",
    ]);
  });

  it("transferWithAuthorization, _recoverSigner and the transfer typehash are byte-identical", () => {
    expect(fnBody(zSrc, "transferWithAuthorization")).toBe(fnBody(morphoImplSrc, "transferWithAuthorization"));
    expect(fnBody(zSrc, "_recoverSigner")).toBe(fnBody(morphoImplSrc, "_recoverSigner"));
    const th = /TRANSFER_AUTHORIZATION_TYPEHASH = keccak256\(\s*("[^"]+")/;
    expect(grab(th, zSrc, "transfer typehash")).toBe(grab(th, morphoImplSrc, "transfer typehash"));
  });
});

describe("Base Zircuit impl: fund-safety shape", () => {
  const hub = fnBody(zSrc, "_hubSendParam");

  it("sends shares / USDC only to the owner, on the hub", () => {
    expect(hub).toContain("p.to = bytes32(uint256(uint160(owner)));");
    expect(hub).toContain("p.dstEid = HUB_EID;");
    // The SendParam is never taken from calldata.
    expect(zSrc).not.toMatch(/function (supplyToZircuit|requestZircuitRedeem)\([^)]*SendParam/);
  });

  it("passes the owner as the composer refund address and sends no value", () => {
    expect(zSrc).toContain("_hubSendParam(owner, minSharesOut, referralCode), owner)");
    expect(zSrc).toContain("_hubSendParam(owner, minAssetsOut, bytes32(0)), owner)");
    expect(zSrc).not.toMatch(/depositAndSend\{|redeemAndSend\{/);
  });

  it("has receive() so the composer's cancel refund call lands", () => {
    expect(zSrc).toMatch(/receive\(\) external payable \{\}/);
  });

  it("checks every external entry point against the immutable allowlist", () => {
    for (const fn of ["supplyToZircuit", "requestZircuitRedeem", "cancelZircuitRedeem"]) {
      const body = fnBody(zSrc, fn);
      expect(body).toContain("isAllowedComposer(composer)");
      expect(body).toContain("msg.sender != facilitator");
      expect(body).toContain("owner != address(this)");
      expect(body).toContain("usedNonces[owner][nonce] = true;");
    }
  });
});
