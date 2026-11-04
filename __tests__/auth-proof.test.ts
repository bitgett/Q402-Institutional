import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { readAuthProof } from "@/app/lib/auth-proof";
import { authHeaders, AUTH_NONCE_HEADER, AUTH_SIGNATURE_HEADER } from "@/app/lib/auth-headers";

const BASE = "https://q402.test/api/transactions";

describe("readAuthProof", () => {
  it("reads nonce + signature from x-q402-* headers", () => {
    const req = new NextRequest(`${BASE}?address=0xabc`, {
      headers: authHeaders({ nonce: "n-hdr", signature: "0xsighdr" }),
    });
    expect(readAuthProof(req)).toEqual({ nonce: "n-hdr", signature: "0xsighdr" });
  });

  it("header wins over query when both are present", () => {
    const req = new NextRequest(`${BASE}?address=0xabc&nonce=n-q&sig=0xsigq&signature=0xsigq2`, {
      headers: { [AUTH_NONCE_HEADER]: "n-hdr", [AUTH_SIGNATURE_HEADER]: "0xsighdr" },
    });
    expect(readAuthProof(req)).toEqual({ nonce: "n-hdr", signature: "0xsighdr" });
  });

  it("falls back to ?nonce=&sig= (short form)", () => {
    const req = new NextRequest(`${BASE}?address=0xabc&nonce=n-q&sig=0xsigq`);
    expect(readAuthProof(req)).toEqual({ nonce: "n-q", signature: "0xsigq" });
  });

  it("falls back to ?nonce=&signature= (long form)", () => {
    const req = new NextRequest(`${BASE}?address=0xabc&nonce=n-q&signature=0xsigq`);
    expect(readAuthProof(req)).toEqual({ nonce: "n-q", signature: "0xsigq" });
  });

  it("prefers ?signature= over ?sig= when both are in the query", () => {
    const req = new NextRequest(`${BASE}?nonce=n-q&signature=0xlong&sig=0xshort`);
    expect(readAuthProof(req).signature).toBe("0xlong");
  });

  it("returns nulls when nothing is supplied", () => {
    const req = new NextRequest(`${BASE}?address=0xabc`);
    expect(readAuthProof(req)).toEqual({ nonce: null, signature: null });
  });

  it("treats empty header / query values as missing", () => {
    const req = new NextRequest(`${BASE}?nonce=&sig=`, {
      headers: { [AUTH_NONCE_HEADER]: "", [AUTH_SIGNATURE_HEADER]: "" },
    });
    expect(readAuthProof(req)).toEqual({ nonce: null, signature: null });
  });

  it("works with a plain Request (no nextUrl)", () => {
    const req = new Request(`${BASE}?address=0xabc`, {
      headers: authHeaders({ nonce: "n-hdr", signature: "0xsighdr" }),
    });
    expect(readAuthProof(req)).toEqual({ nonce: "n-hdr", signature: "0xsighdr" });

    const legacy = new Request(`${BASE}?nonce=n-q&sig=0xsigq`);
    expect(readAuthProof(legacy)).toEqual({ nonce: "n-q", signature: "0xsigq" });
  });

  it("tolerates a minimal { url } request stub without headers", () => {
    const stub = { url: `${BASE}?nonce=n-q&signature=0xsigq` } as unknown as Request;
    expect(readAuthProof(stub)).toEqual({ nonce: "n-q", signature: "0xsigq" });
  });
});

describe("authHeaders", () => {
  it("returns exactly the two x-q402 auth headers", () => {
    expect(authHeaders({ nonce: "abc", signature: "0xdef" })).toEqual({
      "x-q402-nonce": "abc",
      "x-q402-signature": "0xdef",
    });
  });
});
