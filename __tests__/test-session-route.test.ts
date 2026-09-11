/**
 * test-session-route.test.ts
 *
 * Source-level coverage for app/api/test-session/route.ts.
 *
 * Critical invariant (SCA-712 fix): the synthetic session must be a PURE
 * email-custodial session — no address bound. custodialReady requires
 * !emailSession.address; if the route passes SYNTHETIC_MARKER_WALLET as the
 * address arg, the synthetic user is blocked from DashboardV2 and falls through
 * to the legacy email-only view.
 *
 * Custodial ensure gate invariant (SCA-728 fix): the route ALSO provisions a
 * session_trial_key KV entry so email-sandbox returns a non-null apiKey for
 * the synthetic session. Without this, the dashboard ensure effect (page.tsx:307)
 * never fires and custodial provisioning hangs at "Setting up your Agent Wallet…".
 *
 * Security invariants (AC-3, AC-5, AC-9, AC-11):
 *   AC-3  — previewGuard() gates the endpoint; production → 404.
 *   AC-5  — timingSafeEqual constant-time secret comparison.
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

describe("test-session route — SCA-712 pure email-custodial fix", () => {
  it("calls createSession with only SYNTHETIC_EMAIL — no address argument (pure email-custodial)", () => {
    // The one-arg form is the only call to createSession in this file.
    expect(routeSource).toMatch(/createSession\(\s*SYNTHETIC_EMAIL\s*\)/);
  });

  it("does NOT pass SYNTHETIC_MARKER_WALLET to createSession", () => {
    // Passing the marker wallet as address sets emailSession.address, which
    // blocks custodialReady and prevents DashboardV2 from rendering.
    expect(routeSource).not.toMatch(
      /createSession\([^)]*SYNTHETIC_MARKER_WALLET[^)]*\)/,
    );
  });

  it("still uses SYNTHETIC_MARKER_WALLET in the sandbox API-key KV record (not in session)", () => {
    // The marker wallet belongs on the api-key record so relay can resolve the
    // owner, but must NOT appear as the session's bound wallet.
    expect(routeSource).toMatch(
      /apikey:\$\{SYNTHETIC_SANDBOX_KEY\}/,
    );
    expect(routeSource).toMatch(
      /address:\s*SYNTHETIC_MARKER_WALLET\.toLowerCase\(\)/,
    );
  });
});

describe("test-session route — AC-3 production guard", () => {
  it("checks previewGuard() and returns 404 when not enabled", () => {
    expect(routeSource).toMatch(/previewGuard\(\)\s*!==\s*["']enabled["']/);
    expect(routeSource).toMatch(/status:\s*404/);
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

  it("uses TRIAL_PLAN_NAME for the synthetic key plan", () => {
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

  it("seeds the wallet record at aw:{owner}:{walletId} with address + createdAt (minimal — no encryptedPK)", () => {
    // Only the fields project() in ensure actually reads are seeded.
    // encryptedPK is omitted — the marker address has no private key (SCA-711).
    expect(routeSource).toMatch(/`aw:\$\{markerOwner\}:\$\{markerOwner\}`/);
    expect(routeSource).toMatch(/address:\s*SYNTHETIC_MARKER_WALLET/);
    const awSection = routeSource.slice(
      routeSource.indexOf("`aw:${markerOwner}:${markerOwner}`"),
    );
    const recordObject = awSection.slice(0, awSection.indexOf("{ ex:"));
    expect(recordObject).not.toMatch(/encryptedPK/);
    expect(recordObject).not.toMatch(/ownerAddr/);
  });

  it("applies SESSION_TTL_SEC TTL to all three ensure-state KV writes (AC-11, constraint b)", () => {
    // All seeded state must expire with the session — no durable provisioning.
    const ensureSection = routeSource.slice(
      routeSource.indexOf("`email_to_addr:${SYNTHETIC_EMAIL}`"),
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

  it("contains no CDP wallet creation call in the synthetic path (constraint a)", () => {
    // No createAgenticWallet or Wallet.createRandom — no real key material generated.
    expect(routeSource).not.toMatch(/createAgenticWallet/);
    expect(routeSource).not.toMatch(/Wallet\.createRandom/);
  });
});
