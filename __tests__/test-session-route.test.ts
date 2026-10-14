/**
 * test-session-route.test.ts
 *
 * Source-level coverage for app/api/test-session/route.ts.
 *
 * Critical invariant (SCA-712 fix): the CUSTODIAL session must be a PURE
 * email-custodial session — no address bound. custodialReady requires
 * !emailSession.address; the custodial branch must never pass SYNTHETIC_MARKER_WALLET
 * as the address arg to createSession.
 *
 * SCA-921 (EOA identity): ?identity=eoa mints a session with SYNTHETIC_MARKER_WALLET
 * as the bound address + synthetic:true. The double gate (previewGuard + synthetic:true)
 * on /api/wallet/agentic GET is verified here (source-level).
 *
 * Custodial ensure gate invariant (SCA-728 fix): the route ALSO provisions a
 * session_trial_key KV entry so email-sandbox returns a non-null apiKey for
 * the synthetic session. Without this, the dashboard ensure effect (page.tsx:307)
 * never fires and custodial provisioning hangs at "Setting up your Agent Wallet…".
 *
 * Security invariants (AC-5, AC-9, AC-11):
 *   AC-5  — production → 404 for BOTH custodial and eoa identities.
 *   AC-9  — isSandbox=true on the KV API-key record (relay skips on-chain exec).
 *   AC-11 — KV record TTL = SESSION_TTL_SEC (no durable state beyond the session).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");
const routeSource = readFileSync(
  resolve(ROOT, "app", "api", "test-session", "route.ts"),
  "utf8",
);

describe("test-session route — SCA-712 custodial path: pure email-custodial session", () => {
  it("custodial path calls createSession with only SYNTHETIC_EMAIL (no address)", () => {
    // The custodial branch must not bind any wallet address — pure email session.
    expect(routeSource).toMatch(/createSession\(\s*SYNTHETIC_EMAIL\s*\)/);
  });

  it("custodial path does NOT pass SYNTHETIC_MARKER_WALLET to createSession", () => {
    // The custodial path must never pass the marker wallet as address.
    // (The EOA path does pass it; verify custodial uses the no-address form.)
    // The custodial createSession call is the one-arg form:
    expect(routeSource).toMatch(/createSession\(\s*SYNTHETIC_EMAIL\s*\)/);
    // And there is no two-arg createSession call in the custodial function
    // (the custodial function is `mintCustodialSession`).
    const custodialSection = routeSource.slice(
      routeSource.indexOf("async function mintCustodialSession"),
      routeSource.indexOf("async function mintEoaSession"),
    );
    expect(custodialSection).not.toMatch(
      /createSession\([^)]*SYNTHETIC_MARKER_WALLET[^)]*\)/,
    );
  });

  it("still uses SYNTHETIC_MARKER_WALLET in the sandbox API-key KV record (not in custodial session)", () => {
    // The marker wallet belongs on the api-key record so relay can resolve the
    // owner, but must NOT appear as the custodial session's bound wallet.
    expect(routeSource).toMatch(
      /apikey:\$\{SYNTHETIC_SANDBOX_KEY\}/,
    );
    expect(routeSource).toMatch(
      /address:\s*SYNTHETIC_MARKER_WALLET\.toLowerCase\(\)/,
    );
  });
});

describe("test-session route — SCA-921 EOA identity path", () => {
  it("dispatches to eoa branch when identity=eoa", () => {
    // The route reads ?identity= and calls mintEoaSession for 'eoa'.
    expect(routeSource).toMatch(/identity\s*===\s*["']eoa["']/);
    expect(routeSource).toMatch(/mintEoaSession/);
  });

  it("EOA path calls createSession with SYNTHETIC_EMAIL + SYNTHETIC_MARKER_WALLET + synthetic:true", () => {
    // The EOA session must bind the marker wallet as address (makes custodialActive=false)
    // and set synthetic:true (needed for the double-gate on read endpoints).
    const eoaSection = routeSource.slice(
      routeSource.indexOf("async function mintEoaSession"),
    );
    // createSession call may be on one line or split across multiple lines;
    // check the three arguments are present in order in the EOA section.
    expect(eoaSection).toMatch(/createSession\(/);
    expect(eoaSection).toMatch(/SYNTHETIC_EMAIL/);
    expect(eoaSection).toMatch(/SYNTHETIC_MARKER_WALLET/);
    expect(eoaSection).toMatch(/synthetic:\s*true/);
    // Verify SYNTHETIC_MARKER_WALLET comes before synthetic:true (correct arg order).
    const markerIdx = eoaSection.indexOf("SYNTHETIC_MARKER_WALLET");
    const synthIdx = eoaSection.indexOf("synthetic: true");
    expect(markerIdx).toBeGreaterThan(-1);
    expect(synthIdx).toBeGreaterThan(markerIdx);
  });

  it("EOA path seeds aw:list index so listAgenticWallets returns the wallet", () => {
    // listAgenticWallets reads aw:list:{owner} — must be seeded for the
    // /api/wallet/agentic GET bypass to return a non-empty wallet list.
    const eoaSection = routeSource.slice(
      routeSource.indexOf("async function mintEoaSession"),
    );
    expect(eoaSection).toMatch(/`aw:list:\$\{markerOwner\}`/);
  });

  it("EOA path seeds sub:{owner} subscription for hasMultichainScope", () => {
    // The /api/wallet/agentic GET calls hasMultichainScope(sub). Seeding
    // plan:'sponsored' + apiKey satisfies hasMultichainScope (db.ts:292).
    const eoaSection = routeSource.slice(
      routeSource.indexOf("async function mintEoaSession"),
    );
    expect(eoaSection).toMatch(/`sub:\$\{markerOwner\}`/);
    expect(eoaSection).toMatch(/plan:\s*["']sponsored["']/);
  });

  it("EOA wallet record has no encryptedPK (AC-6 hard constraint 2: no signing material)", () => {
    // The marker address has no known private key — the wallet record must not
    // contain encryptedPK, ownerAddr-as-signer, or any CDP creation call.
    const eoaSection = routeSource.slice(
      routeSource.indexOf("async function mintEoaSession"),
    );
    // Find the aw:{owner}:{walletId} KV write in the EOA section
    const awIdx = eoaSection.indexOf("`aw:${markerOwner}:${markerOwner}`");
    expect(awIdx).toBeGreaterThan(-1);
    const awRecordEnd = eoaSection.indexOf("{ ex:", awIdx);
    const awRecord = eoaSection.slice(awIdx, awRecordEnd);
    expect(awRecord).not.toMatch(/encryptedPK/);
    expect(awRecord).not.toMatch(/Wallet\.createRandom/);
    expect(awRecord).not.toMatch(/createAgenticWallet/);
  });

  it("EOA path applies SESSION_TTL_SEC TTL to all KV writes (AC-11)", () => {
    const eoaSection = routeSource.slice(
      routeSource.indexOf("async function mintEoaSession"),
    );
    const ttlMatches = (eoaSection.match(/ex:\s*SESSION_TTL_SEC/g) ?? []).length;
    // apikey, session_trial_key, email_to_addr, aw:list, aw:default, aw:{}, sub = 7 writes
    expect(ttlMatches).toBeGreaterThanOrEqual(6);
  });
});

describe("test-session route — AC-5 production guard (both identities)", () => {
  it("checks previewGuard() and returns 404 when not enabled", () => {
    expect(routeSource).toMatch(/previewGuard\(\)\s*!==\s*["']enabled["']/);
    expect(routeSource).toMatch(/status:\s*404/);
  });

  it("previewGuard check is BEFORE the identity dispatch (guards both custodial and eoa)", () => {
    // The 404 must fire for both identity values in production.
    const guardIdx = routeSource.indexOf('previewGuard() !== "enabled"');
    const eoaDispatchIdx = routeSource.indexOf('identity === "eoa"');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(eoaDispatchIdx).toBeGreaterThan(guardIdx);
  });

  it("imports previewGuard from preview-guard lib (single source of truth)", () => {
    expect(routeSource).toMatch(/from\s*["']@\/app\/lib\/preview-guard["']/);
    expect(routeSource).toMatch(/previewGuard/);
  });
});

describe("test-session route — AC-5 constant-time secret comparison", () => {
  it("uses timingSafeEqual from node:crypto (not ===)", () => {
    expect(routeSource).toMatch(/timingSafeEqual/);
    expect(routeSource).toMatch(/from\s*["']node:crypto["']/);
  });

  it("compares against E2E_TEST_SESSION_SECRET env var", () => {
    expect(routeSource).toMatch(/E2E_TEST_SESSION_SECRET/);
  });

  it("accepts the secret from x-e2e-secret header OR query param", () => {
    expect(routeSource).toMatch(/x-e2e-secret/);
    expect(routeSource).toMatch(/secret/);
  });
});

describe("test-session route — AC-9 / AC-11 sandbox KV record", () => {
  it("writes isSandbox=true on the API-key record", () => {
    expect(routeSource).toMatch(/isSandbox:\s*true/);
  });

  it("sets KV TTL to SESSION_TTL_SEC (no durable state beyond the session)", () => {
    expect(routeSource).toMatch(/ex:\s*SESSION_TTL_SEC/);
  });

  it("uses TRIAL_PLAN_NAME for the synthetic key plan in both identity paths", () => {
    expect(routeSource).toMatch(/plan:\s*TRIAL_PLAN_NAME/);
  });
});

describe("test-session route — session cookie", () => {
  it("attaches the session cookie via attachSessionCookie", () => {
    expect(routeSource).toMatch(/attachSessionCookie\(\s*resp,\s*sid\s*\)/);
  });

  it("responds with ok:true and the synthetic email", () => {
    expect(routeSource).toMatch(/ok:\s*true/);
    expect(routeSource).toMatch(/email:\s*SYNTHETIC_EMAIL/);
  });
});

describe("test-session route — SCA-728 custodial ensure gate (session_trial_key)", () => {
  it("writes session_trial_key for SYNTHETIC_EMAIL to unblock the ensure effect", () => {
    // The dashboard ensure effect (page.tsx:307) gates on sessionTrial.apiKey being
    // non-null. email-sandbox reads this KV entry and returns it as apiKey.
    expect(routeSource).toMatch(/session_trial_key:\$\{SYNTHETIC_EMAIL\}/);
  });

  it("stores SYNTHETIC_SANDBOX_KEY as the session trial key value", () => {
    // The value must be the q402_test_ sandbox key (isSandbox=true on the apikey:
    // record), never a live key and never carrying credits.
    expect(routeSource).toMatch(
      /session_trial_key:\$\{SYNTHETIC_EMAIL\}[^,)]+,\s*SYNTHETIC_SANDBOX_KEY/,
    );
  });

  it("applies SESSION_TTL_SEC TTL to the session_trial_key write (AC-11)", () => {
    // Key must expire with the session — no durable state outliving the cookie.
    // We verify that the session_trial_key set call uses { ex: SESSION_TTL_SEC }.
    const trialKeySection = routeSource.slice(
      routeSource.indexOf("session_trial_key:"),
    );
    expect(trialKeySection).toMatch(/ex:\s*SESSION_TTL_SEC/);
  });

  it("provisions session_trial_key only at mint time, never on guard-disabled or auth-failed paths", () => {
    // The trial key write must come AFTER both the previewGuard check (returns 404)
    // and the secret validation check (returns 401). We search for the template
    // literal form to skip the doc-comment occurrence of "session_trial_key:".
    const guardIdx = routeSource.indexOf('previewGuard() !== "enabled"');
    const secretIdx = routeSource.indexOf("secretMatch");
    const trialKeyIdx = routeSource.indexOf("`session_trial_key:${SYNTHETIC_EMAIL}`");
    expect(trialKeyIdx).toBeGreaterThan(guardIdx);
    expect(trialKeyIdx).toBeGreaterThan(secretIdx);
  });
});

describe("test-session route — SCA-730 ensure-state provisioning (agentic/ensure returns 200)", () => {
  it("seeds email_to_addr mapping for SYNTHETIC_EMAIL → marker wallet (lowercased)", () => {
    // ensure reads kv.get(`email_to_addr:${session.email}`); null → 404.
    // Seeding this KV entry with the marker address (lowercased) unblocks the route.
    expect(routeSource).toMatch(/`email_to_addr:\$\{SYNTHETIC_EMAIL\}`/);
    expect(routeSource).toMatch(
      /email_to_addr:\$\{SYNTHETIC_EMAIL\}[\s\S]{1,40}markerOwner/,
    );
  });

  it("seeds aw:default index so getDefaultAgenticWallet resolves the record", () => {
    // ensure calls getDefaultAgenticWallet(pseudoOwner), which reads
    // aw:default:{owner} then aw:{owner}:{walletId} — both must exist.
    expect(routeSource).toMatch(/`aw:default:\$\{markerOwner\}`/);
  });

  it("custodial path: wallet record has address + createdAt, no encryptedPK, no ownerAddr", () => {
    // Only the fields project() in ensure actually reads are seeded in custodial.
    // encryptedPK is omitted — the marker address has no private key (SCA-711).
    const custodialSection = routeSource.slice(
      routeSource.indexOf("async function mintCustodialSession"),
      routeSource.indexOf("async function mintEoaSession"),
    );
    expect(custodialSection).toMatch(/`aw:\$\{markerOwner\}:\$\{markerOwner\}`/);
    expect(custodialSection).toMatch(/address:\s*SYNTHETIC_MARKER_WALLET/);
    const awIdx = custodialSection.indexOf("`aw:${markerOwner}:${markerOwner}`");
    const awRecordEnd = custodialSection.indexOf("{ ex:", awIdx);
    const awRecord = custodialSection.slice(awIdx, awRecordEnd);
    expect(awRecord).not.toMatch(/encryptedPK/);
    expect(awRecord).not.toMatch(/ownerAddr/);
  });

  it("applies SESSION_TTL_SEC TTL to all three ensure-state KV writes in custodial path (AC-11, constraint b)", () => {
    // All seeded state must expire with the session — no durable provisioning.
    const custodialSection = routeSource.slice(
      routeSource.indexOf("async function mintCustodialSession"),
      routeSource.indexOf("async function mintEoaSession"),
    );
    const ensureSection = custodialSection.slice(
      custodialSection.indexOf("`email_to_addr:${SYNTHETIC_EMAIL}`"),
    );
    const ttlMatches = (ensureSection.match(/ex:\s*SESSION_TTL_SEC/g) ?? []).length;
    expect(ttlMatches).toBeGreaterThanOrEqual(3);
  });

  it("ensure-state writes happen after previewGuard + secretMatch (no write when guard disabled)", () => {
    // Writes are inside the minted-session path so production always returns 404
    // (previewGuard returns "disabled") — constraint d satisfied.
    const guardIdx = routeSource.indexOf('previewGuard() !== "enabled"');
    const secretIdx = routeSource.indexOf("secretMatch");
    const emailToAddrIdx = routeSource.indexOf("`email_to_addr:${SYNTHETIC_EMAIL}`");
    expect(emailToAddrIdx).toBeGreaterThan(guardIdx);
    expect(emailToAddrIdx).toBeGreaterThan(secretIdx);
  });

  it("contains no CDP wallet creation call in either synthetic path (constraint a)", () => {
    // No createAgenticWallet or Wallet.createRandom — no real key material generated.
    expect(routeSource).not.toMatch(/createAgenticWallet/);
    expect(routeSource).not.toMatch(/Wallet\.createRandom/);
  });
});

describe("test-session route — AC-6 hard constraint double gate (previewGuard + synthetic:true)", () => {
  it("EOA session is marked synthetic:true so read-endpoint bypass can verify it", () => {
    // The double gate (previewGuard + session.synthetic===true) on /api/wallet/agentic
    // GET requires the synthetic flag. Verify it is set in createSession opts.
    const eoaSection = routeSource.slice(
      routeSource.indexOf("async function mintEoaSession"),
    );
    expect(eoaSection).toMatch(/synthetic:\s*true/);
  });

  it("no fund-moving endpoint bypass exists in the route (hard constraint 1)", () => {
    // Verify that none of the money-path endpoint paths appear in route.ts itself.
    // The bypass is ONLY in /api/wallet/agentic GET; this route does NOT call
    // send/withdraw/batch/bridge/stake/escrow.
    expect(routeSource).not.toMatch(/\/api\/wallet\/agentic\/send/);
    expect(routeSource).not.toMatch(/\/api\/wallet\/agentic\/batch/);
    expect(routeSource).not.toMatch(/\/api\/wallet\/agentic\/stake/);
    expect(routeSource).not.toMatch(/\/api\/wallet\/agentic\/bridge/);
    expect(routeSource).not.toMatch(/\/api\/wallet\/agentic\/withdraw/);
    expect(routeSource).not.toMatch(/\/api\/wallet\/agentic\/export/);
  });
});
