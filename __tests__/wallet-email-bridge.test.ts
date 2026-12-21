/**
 * wallet-email-bridge.test.ts
 *
 * Read-side bridge between a bound wallet and its email pseudo-account.
 * Doesn't move any data, but surfaces the email pseudo's trial state into
 * the wallet's /api/keys/provision response so a wallet-only login can
 * still see the trial credits + keys the user got via email signup.
 *
 * The regression mode this catches: someone refactors the bridge into
 * a no-op (drops the kv.set on bind, drops the loadBoundEmailTrial
 * lookup on provision) and the wallet-only login silently loses
 * visibility of the trial again — exactly the bug we just shipped a
 * fix for. Source-grep level only; an integration test would need a
 * full KV mock + signed-bind ECDSA round-trip.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// CRLF→LF normalization for line-ending agnostic source greps.
function readLF(p: string): string {
  return readFileSync(p, "utf8").replace(/\r\n/g, "\n");
}
const ROOT = resolve(__dirname, "..");
const bindSource         = readLF(resolve(ROOT, "app", "api", "auth", "wallet-bind",   "route.ts"));
const trialActivateSource = readLF(resolve(ROOT, "app", "api", "trial", "activate",   "route.ts"));
const provisionSource    = readLF(resolve(ROOT, "app", "api", "keys", "provision",    "route.ts"));
const dashboardSource    = readLF(resolve(ROOT, "app", "dashboard", "page.tsx"));
const transactionsSource = readLF(resolve(ROOT, "app", "api", "transactions",         "route.ts"));
// v2 Developer view — after the v2-shell adoption, the bridged trial KEY +
// EXPIRY are surfaced by the provision endpoint (server-side bridge into
// trialApiKey / trialExpiresAt) and read here, rather than via a client-side
// boundEmailTrial?.apiKey fallback in page.tsx. page.tsx still consumes the
// bridge for CREDIT scoping + the auto-flip active-trial signal.
const developerViewSource = readLF(resolve(ROOT, "app", "dashboard", "v2", "views", "DeveloperView.tsx"));

describe("wallet_email_link write — both bind paths populate the bridge", () => {
  it("/api/auth/wallet-bind invokes writeWalletEmailBridge BEFORE pairSessionWithWallet", () => {
    // The bridge helper now performs SET NX on both directions; a conflict
    // means a concurrent bind beat us to the claim. We MUST gate the
    // session commit on a successful bridge claim — committing the session
    // first and then discovering the bridge conflicts would leave the
    // session pointing at a wallet the global index doesn't claim for
    // this email. So the call order flips: bridge first, then pair.
    //
    // The bridge write was previously a fire-and-forget Promise.all().catch;
    // the helper (app/lib/wallet-email-bridge.ts) now wraps both writes
    // with retry + ops alert on persistent failure. The route must use
    // the helper AND await it.
    expect(bindSource).toMatch(/from\s+["']@\/app\/lib\/wallet-email-bridge["']/);
    expect(bindSource).toMatch(/await\s+writeWalletEmailBridge\(/);
    // One earlier pairing is allowed: both indexes already hold this exact
    // pair, so there is no bridge write to wait for (a new sign-in by an
    // already linked account).
    const alreadyLinked = /\(existingEmailLc === emailLc && existingWalletLc === verifiedAddr\)\s*\)\s*\{[^}]*?if \(session\.address !== verifiedAddr\) await pairSessionWithWallet\(sid, verifiedAddr\);/;
    expect(bindSource).toMatch(alreadyLinked);
    expect(bindSource.match(/await pairSessionWithWallet\(/g)).toHaveLength(2);
    const pairIdx = bindSource.lastIndexOf("pairSessionWithWallet(");
    const writeIdx = bindSource.indexOf("await writeWalletEmailBridge(");
    expect(pairIdx).toBeGreaterThan(0);
    expect(writeIdx).toBeGreaterThan(0);
    expect(writeIdx).toBeLessThan(pairIdx);
  });

  it("/api/auth/wallet-bind uses a 10y TTL on the bridge (mirrors trial_used sentinels)", () => {
    expect(bindSource).toMatch(/WALLET_EMAIL_LINK_TTL\s*=\s*10\s*\*\s*365/);
  });

  it("/api/trial/activate also invokes writeWalletEmailBridge when adopting an email session", () => {
    expect(trialActivateSource).toMatch(/from\s+["']@\/app\/lib\/wallet-email-bridge["']/);
    expect(trialActivateSource).toMatch(/await\s+writeWalletEmailBridge\(/);
    expect(trialActivateSource).toMatch(/adoptedEmail/);
  });

  it("neither bind path retains the legacy fire-and-forget Promise.all().catch pattern", () => {
    // Regression guard: previous revision used `Promise.all([...]).catch(...)`
    // without await. Persistent KV failures silently dropped the index
    // write. The helper now retries and pages ops on persistent failure.
    expect(bindSource).not.toMatch(/Promise\.all\(\s*\[[\s\S]*?kv\.set\(\s*walletEmailLinkKey/);
    expect(trialActivateSource).not.toMatch(/Promise\.all\(\s*\[[\s\S]*?wallet_email_link:\$\{addr\}/);
  });
});

describe("writeWalletEmailBridge helper", () => {
  const helperSrc = readLF(resolve(ROOT, "app", "lib", "wallet-email-bridge.ts"));

  it("writes BOTH directions of the bridge", () => {
    expect(helperSrc).toMatch(/wallet_email_link:\$\{addr\}/);
    expect(helperSrc).toMatch(/email_to_wallet:\$\{email\}/);
  });

  it("uses SET NX semantics on every write (atomic claim, not last-write-wins)", () => {
    // The race-safe guarantee lives in the helper: two concurrent binds
    // for the same email or wallet must not both pass. SET NX (claim only
    // if absent) + an explicit GET-and-compare on collision gives us
    // atomic claim-or-conflict without a true transaction.
    expect(helperSrc).toMatch(/kv\.set\([^)]+nx:\s*true[^)]+ex:\s*ttlSec/);
  });

  it("returns a conflict shape that distinguishes email vs wallet collisions", () => {
    expect(helperSrc).toMatch(/conflict:\s*"email_already_bound"/);
    expect(helperSrc).toMatch(/conflict:\s*"wallet_already_bound"/);
  });

  it("rolls back the email claim if the wallet side conflicts (and we wrote it ourselves)", () => {
    // Without this rollback, a wallet-side conflict would leave a stale
    // email→wallet pointer for OUR wallet that no future bind matches.
    expect(helperSrc).toMatch(/if\s*\(\s*emailClaim\.status\s*===\s*"claimed"\s*\)[\s\S]+?kv\.del\(emailKey\)/);
  });

  it("retries each write up to 3 attempts with backoff", () => {
    expect(helperSrc).toMatch(/RETRY_DELAYS\s*=\s*\[\s*50,\s*250,\s*750\s*\]/);
    expect(helperSrc).toMatch(/for\s*\(\s*let\s+attempt\s*=\s*0;\s*attempt\s*<\s*RETRY_DELAYS\.length/);
  });

  it("emits a deduped ops alert on persistent failure (1h TTL)", () => {
    expect(helperSrc).toMatch(/sendOpsAlert/);
    expect(helperSrc).toMatch(/bridge_write_alert:\$\{addr\}/);
    expect(helperSrc).toMatch(/ex:\s*3600/);
    expect(helperSrc).toMatch(/nx:\s*true/);
  });
});

describe("/api/keys/provision — bridge read into trial union", () => {
  it("defines loadBoundEmailTrial helper that resolves the pseudo via wallet_email_link", () => {
    expect(provisionSource).toMatch(/async function loadBoundEmailTrial/);
    expect(provisionSource).toMatch(/walletEmailLinkKey\(addr\)/);
    expect(provisionSource).toMatch(/emailToAddrKey\(linkedEmail\)/);
  });

  it("returns null on any drift (missing link, missing email_to_addr, missing pseudo sub)", () => {
    // Three null-return paths. Each protects the dashboard from
    // rendering empty/undefined trial state on bridge breakage.
    const fn = provisionSource.match(/async function loadBoundEmailTrial[\s\S]+?\n\}/);
    expect(fn).toBeTruthy();
    const body = fn![0];
    expect(body).toMatch(/if\s*\(\s*!linkedEmail\s*\)\s*return null/);
    expect(body).toMatch(/if\s*\(\s*!pseudoAddr\s*\)\s*return null/);
    expect(body).toMatch(/if\s*\(\s*!pseudoSub\s*\)\s*return null/);
  });

  it("provision response surfaces boundEmailTrial AND trialApiKey from the bridge", () => {
    expect(provisionSource).toMatch(/boundEmailTrial:/);
    // trialApiKey should fall back to the bridge when the wallet's own
    // trial slot is empty.
    expect(provisionSource).toMatch(/trialApiKey\s*\|\|\s*boundEmailTrial\?\.apiKey/);
  });

  it("isTrialActive reflects the bridge's trialExpiresAt when wallet sub has no own trial", () => {
    expect(provisionSource).toMatch(
      /isTrialActive[\s\S]+?boundEmailTrial[\s\S]+?trialExpiresAt[\s\S]+?>\s*new Date\(\)/,
    );
  });

  it("read-side only — no migration write inside loadBoundEmailTrial", () => {
    // Phase 1.5 must not delete or move the pseudo's data. Anyone
    // wanting that should target Phase 2's separate migration job.
    const fn = provisionSource.match(/async function loadBoundEmailTrial[\s\S]+?\n\}/);
    expect(fn).toBeTruthy();
    const body = fn![0];
    expect(body).not.toMatch(/kv\.del\(/);
    expect(body).not.toMatch(/kv\.set\(/);
    expect(body).not.toMatch(/setSubscription/);
  });
});

describe("/api/transactions — pseudo tx history merged into wallet response", () => {
  // Without this merge, a wallet-only login would see the bridged trial
  // keys + credits but the TX rows accrued under the pseudo would
  // appear missing. Half-merge state, very confusing for users.

  it("resolves the bridge via wallet_email_link → email_to_addr (same chain as provision)", () => {
    expect(transactionsSource).toMatch(/walletEmailLinkKey\(addr\)/);
    expect(transactionsSource).toMatch(/emailToAddrKey\(linkedEmail\)/);
  });

  it("loads the pseudo's tx history when bridge resolves to a non-self address", () => {
    // pseudoAddr !== addr guards against a self-loop if some future
    // migration ever writes wallet_email_link → email_to_addr → wallet.
    expect(transactionsSource).toMatch(/pseudoAddr\s*!==\s*addr/);
    expect(transactionsSource).toMatch(/getRelayedTxs\(pseudoAddr\b/);
  });

  it("dedups by relayTxHash so a tx recorded under both lists never doubles", () => {
    // Pseudo and wallet write into different per-address month lists,
    // so duplicates shouldn't be possible in theory. The Set-based
    // dedup is belt-and-suspenders for any historical drift.
    expect(transactionsSource).toMatch(/seen\s*=\s*new Set/);
    expect(transactionsSource).toMatch(/relayTxHash\?\.\s*toLowerCase\(\)/);
  });

  it("recomputes thisMonthCount over the MERGED list (not just the wallet's)", () => {
    // If thisMonthCount stayed wallet-only, the dashboard's credit-used
    // display would understate by however many trial relays happened
    // this month. The audit's bug exactly.
    expect(transactionsSource).toMatch(/mergedTxs\.filter\(tx\s*=>\s*new Date\(tx\.relayedAt\)\s*>=\s*monthStart\)/);
  });

  it("never throws when the bridge can't be loaded — degrades to wallet-only txs", () => {
    // The whole bridge load is inside try/catch; on failure it falls through
    // with own txs only and flags `pseudoLoadFailed` (no rethrow).
    expect(transactionsSource).toMatch(
      /catch\s*\{[\s\S]*?own txs only[\s\S]*?pseudoLoadFailed\s*=\s*true/,
    );
  });

  it("does NOT require a second signature from the pseudo (wallet's signed nonce is sufficient)", () => {
    // The wallet-bind that established the bridge already proved
    // ownership. Forcing a pseudo-side signature would require the user
    // to also sign in via email, defeating the wallet-only login UX.
    const bridgeBlock = transactionsSource.match(/Bridge read[\s\S]+?mergedTxs\s*=/);
    expect(bridgeBlock).toBeTruthy();
    expect(bridgeBlock![0]).not.toMatch(/requireAuth/);
    expect(bridgeBlock![0]).not.toMatch(/requireFreshAuth/);
  });

  it("surfaces bridgedFromPseudo in the response for client-side labelling", () => {
    expect(transactionsSource).toMatch(/bridgedFromPseudo/);
  });
});

describe("dashboard — boundEmailTrial fallback consumed in trial scope", () => {
  it("declares the boundEmailTrial state and mirrors it from provision response", () => {
    expect(dashboardSource).toMatch(/const \[boundEmailTrial, setBoundEmailTrial\]/);
    expect(dashboardSource).toMatch(/provData\.boundEmailTrial/);
  });

  it("bridged trial KEY is surfaced via the provision endpoint's trialApiKey, read by the v2 Developer view", () => {
    // Post v2-shell: the client no longer derives a boundEmailTrial?.apiKey
    // fallback string. Instead the provision endpoint bridges the pseudo's
    // trial key into its `trialApiKey` field (server-side), and the v2
    // DeveloperView reads exactly that — so a wallet-only login of a bound
    // user still sees the trial key.
    expect(provisionSource).toMatch(/trialApiKey/);
    expect(developerViewSource).toMatch(/prov\?\.trialApiKey/);
  });

  it("trialCredits falls back to boundEmailTrial.credits (preserves 0 when no bridge)", () => {
    expect(dashboardSource).toMatch(/boundEmailTrial\?\.credits\s*\?\?\s*0/);
  });

  it("page.tsx mirrors the bridged credits + keys from the provision response", () => {
    // The bridge is still consumed client-side for CREDIT scoping. page.tsx
    // reads provData.boundEmailTrial and pulls the bridged trial key strings
    // (trialApiKey / trialSandboxApiKey) into the boundEmailTrial state so the
    // scoped credit derivation can fall back to them.
    const mirrorBlock = dashboardSource.match(/const bet = provData\.boundEmailTrial[\s\S]+?setBoundEmailTrial\(\{[\s\S]+?\}\);/);
    expect(mirrorBlock).toBeTruthy();
    expect(mirrorBlock![0]).toMatch(/provData\.trialApiKey/);
    expect(mirrorBlock![0]).toMatch(/provData\.trialSandboxApiKey/);
  });

  it("auto-flip treats a bridged trial as an active-trial signal", () => {
    expect(dashboardSource).toMatch(/bridgedTrialSignal/);
    expect(dashboardSource).toMatch(/walletHasTrialSignal\s*\|\|\s*emailHasTrialSignal\s*\|\|\s*bridgedTrialSignal/);
  });

  it("days-left chip surfaces the bridged trial expiry via the provision endpoint, read by the v2 Developer view", () => {
    // The bridged expiry is bridged into the provision response's
    // trialExpiresAt (server-side) and the v2 DeveloperView computes its
    // trial days-left from prov.trialExpiresAt — no client-side
    // boundEmailTrial?.trialExpiresAt fallback needed anymore.
    expect(provisionSource).toMatch(/trialExpiresAt/);
    expect(developerViewSource).toMatch(/prov\.trialExpiresAt/);
  });
});
