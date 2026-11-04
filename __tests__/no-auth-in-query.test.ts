// Guard: browser code must not put wallet-auth signatures in URLs.
//
// The session signature is a 1-hour bearer credential. Anything in a query
// string lands in Vercel request logs, proxies and browser history, so client
// fetches send it via authHeaders() (x-q402-nonce / x-q402-signature) and keep
// only non-secret selectors such as `address` in the URL. See
// app/lib/auth-headers.ts (client) and app/lib/auth-proof.ts (server).
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative, sep } from "path";

const ROOT = join(__dirname, "..");
const APP = join(ROOT, "app");
const API = join(APP, "api");

const AUTH_KEYS = "nonce|sig|signature";

// `?nonce=${...}` / `&sig=${...}` inside a template literal.
const TEMPLATE_PARAM = new RegExp(String.raw`[?&](?:${AUTH_KEYS})=\$\{`);
// url.searchParams.set("sig", ...) / params.append("nonce", ...)
const SEARCH_PARAMS_CALL = new RegExp(String.raw`\.(?:set|append)\(\s*["'\`](?:${AUTH_KEYS})["'\`]`);
// A key named nonce / sig / signature (shorthand or `key:`) in an object literal.
const OBJECT_KEY = new RegExp(String.raw`(?:^|[{,\s])(?:${AUTH_KEYS})\s*(?:[:,}]|$)`, "m");

function collectClientFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (full === API) continue;
    if (statSync(full).isDirectory()) {
      out.push(...collectClientFiles(full));
    } else if (/\.(tsx?|mjs|js)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** Bodies of every `new URLSearchParams({ ... })` object literal (brace-matched). */
function urlSearchParamsObjects(src: string): string[] {
  const out: string[] = [];
  const re = /new\s+URLSearchParams\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const start = m.index + m[0].length - 1; // the opening "{"
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) {
          out.push(src.slice(start + 1, i));
          break;
        }
      }
    }
  }
  return out;
}

function findViolations(src: string): string[] {
  const hits: string[] = [];
  src.split(/\r?\n/).forEach((line, i) => {
    if (TEMPLATE_PARAM.test(line) || SEARCH_PARAMS_CALL.test(line)) {
      hits.push(`L${i + 1}: ${line.trim()}`);
    }
  });
  for (const body of urlSearchParamsObjects(src)) {
    if (OBJECT_KEY.test(body)) {
      hits.push(`new URLSearchParams({${body.replace(/\s+/g, " ").trim()}})`);
    }
  }
  return hits;
}

describe("no wallet-auth signature in client fetch URLs", () => {
  it("detector catches the patterns it guards against", () => {
    const bad = [
      "fetch(`/api/transactions?address=${a}&nonce=${encodeURIComponent(auth.nonce)}&sig=${auth.signature}`)",
      "fetch(`/api/watchlist?nonce=${n}`)",
      'url.searchParams.set("sig", creds.signature);',
      "url.searchParams.append('signature', s);",
      "new URLSearchParams({ address, nonce: auth.nonce, sig: auth.signature })",
      "new URLSearchParams({ address: addr, nonce, sig: signature })",
      "new URLSearchParams({\n  walletId,\n  ...(force ? { force: \"1\" } : {}),\n  signature: creds.signature,\n})",
    ];
    for (const s of bad) expect(findViolations(s), s).not.toHaveLength(0);

    const good = [
      "fetch(`/api/transactions?address=${addr}`, { headers: authHeaders(auth) })",
      'url.searchParams.set("address", ownerAddress);',
      "new URLSearchParams({ address: addr, walletId, ...(force ? { force: \"1\" } : {}) })",
      "body: JSON.stringify({ address, nonce: auth.nonce, signature: auth.signature })",
    ];
    for (const s of good) expect(findViolations(s), s).toHaveLength(0);
  });

  it("app/ client files keep nonce/signature out of URLs", () => {
    const offenders: string[] = [];
    for (const file of collectClientFiles(APP)) {
      const hits = findViolations(readFileSync(file, "utf8"));
      const rel = relative(ROOT, file).split(sep).join("/");
      for (const h of hits) offenders.push(`${rel} ${h}`);
    }
    expect(
      offenders,
      "Send wallet-auth creds with authHeaders() from app/lib/auth-headers.ts, not in the URL",
    ).toEqual([]);
  });
});
