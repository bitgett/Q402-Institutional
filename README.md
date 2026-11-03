# Q402 - Gasless payments for AI agents and apps

> Pay USDC, USDT, RLUSD, or USDG across **12 EVM chains** with $0 in gas. A user or
> an AI agent signs once; the Q402 relayer submits the transaction and covers the gas,
> and the recipient receives 100%. Built on EIP-7702 + EIP-712, callable from a browser,
> a Node backend, or any MCP client (Claude, Codex, Cursor, Cline, Copilot, Hermes).

[![sdk](https://img.shields.io/badge/sdk-v1.9.0--base--x402-yellow)](public/q402-sdk.js)
[![mcp](https://img.shields.io/badge/npm-@quackai/q402--mcp-blue)](https://www.npmjs.com/package/@quackai/q402-mcp)
[![chains](https://img.shields.io/badge/chains-12-yellow)](#supported-chains)

**Live**: https://q402.quackai.ai &nbsp;·&nbsp; **MCP**: https://q402.quackai.ai/claude &nbsp;·&nbsp; **Free trial**: https://q402.quackai.ai/event &nbsp;·&nbsp; **Docs**: https://q402.quackai.ai/docs

> **[→ x402 on Base is live](X402.md)** — the full protocol, not just the settlement
> primitive. `q402.quackai.ai/x402/stats` answers 402, takes an `X-PAYMENT` retry, and
> returns the settlement tx. **Needs one person**: submitting the URL to x402scan.
> Two open items for the team are noted at the end of that page.

---

## What is Q402

Users need a native gas token just to move stablecoins. Q402 removes that step: the
user (or an agent) signs an EIP-712 authorization off-chain, the relayer submits a
Type-4 (EIP-7702) transaction and pays the gas, and the recipient receives 100%.

```
User signs EIP-712 off-chain
  → Q402 relayer submits an EIP-7702 Type-4 tx (and pays the gas)
    → USDC / USDT / RLUSD / USDG moves to the recipient
      → recipient receives 100%, sender pays $0
```

The same primitive serves people (browser / backend) and AI agents (one API key, every
chain). Beyond one-shot transfers: payment requests (invoices), recurring rules,
cross-chain bridges (Chainlink CCIP for USDC, LayerZero OFT for USDT), stablecoin yield,
Q staking, non-custodial escrow, and RedStone price/NAV triggers. Every settlement leaves
a signed Trust Receipt.

---

## Quickstart

**Dashboard** - sign up at [q402.quackai.ai](https://q402.quackai.ai) with Google, email,
or a wallet for live + sandbox keys, transaction history, and Gas Tank balances.

**Browser SDK** - drop it into any page with `window.ethereum`:

```html
<script src="https://q402.quackai.ai/q402-sdk.js"></script>
<script>
  const q402 = new Q402Client({ apiKey: "q402_live_…", chain: "bnb" });
  await q402.pay({ to: recipient, amount: "10.00", token: "USDT" });
</script>
```

The SDK handles EIP-712 + EIP-7702 + the relay POST. The user signs once.

**AI agent (MCP)** - one line, then ask your agent to finish setup:

```bash
claude mcp add q402 -- npx -y @quackai/q402-mcp
# or: codex mcp add q402 -- npx -y @quackai/q402-mcp
```

Then say **"Set up Q402"**. The agent runs `q402_doctor`, creates `~/.q402/mcp.env`, and
walks you through pasting keys in your editor (never in chat). Per-client configs (Cursor,
Cline, Copilot, Hermes) and the full tool surface are on [/claude](https://q402.quackai.ai/claude).

---

## Supported chains

| Chain | Chain ID | Tokens | Status |
|---|---|---|---|
| BNB Chain | 56 | USDC, USDT | live |
| Ethereum Mainnet | 1 | USDC, USDT, RLUSD | live |
| Avalanche C-Chain | 43114 | USDC, USDT | live |
| X Layer | 196 | USDC, USDT | live |
| Stable Chain | 988 | USDT0 (aliased to USDC/USDT) | live |
| Mantle | 5000 | USDC, USDT (USDT0) | live |
| Injective EVM | 1776 | USDC, USDT | live |
| Monad | 143 | USDC, USDT (USDT0) | live |
| Scroll | 534352 | USDC, USDT | live |
| Arbitrum One | 42161 | USDC, USDT | live |
| Base | 8453 | USDC, USDT | live |
| Robinhood Chain | 4663 | USDG | live |

RLUSD is Ethereum-only (issuer constraint, 18 decimals). Robinhood Chain is USDG-only
(Paxos, 6 decimals). Injective supports native Circle USDC (CCTP) + USDT.

---

## MCP tools

**51 tools across ten capabilities** (Payments & wallet, Treasury memory, Recurring,
Bridge, Yield, Token launches, Staking, Payment requests, Escrow, Triggers). Read-only by default; live
mode needs a live API key, a signing path, and an explicit in-chat confirmation. The nine
fund-moving tools use two-phase consent: the first call returns a `needs_confirmation`
preview plus a `consentToken`, and only a re-call with that token executes.

Full grouped reference: the [`@quackai/q402-mcp` README](https://github.com/quackai-org/q402-mcp#tools-exposed)
and [/claude](https://q402.quackai.ai/claude).

---

## Security model

- **EIP-712 witness** (`TransferAuthorization`) proves the user authorized this exact transfer (owner / token / recipient / amount / nonce / deadline).
- **EIP-7702 authorization** delegates the EOA to the pinned Q402 impl for one tx, via ethers' native `Wallet.authorize()`. Reversible anytime with `q402_clear_delegation`; the next payment recreates it.
- **Authorization lock**: the relay route pins `authorization.chainId` + `address` to `contracts.manifest.json` at request time, so a client cannot smuggle a different impl contract.
- **Replay**: every settled tx hash is sealed in KV (`used_txhash:{hash}`); the same on-chain tx cannot activate a subscription twice.
- **Custody**: on user-signed payments the key signs locally and never leaves the device. Agent Wallets use an encrypted, server-managed key (Mode C) bounded by per-transaction and daily caps.

More: the [EIP-7702 delegation guide](https://q402.quackai.ai/docs#eip-7702-delegation) and `/docs`.

---

## Contract addresses

The single source of truth for chain × contract pinning is
[`contracts.manifest.json`](contracts.manifest.json): payment impls, bridge senders,
token addresses, and EIP-712 domains, per chain. Reference sender-contract sources
(kept verbatim as deployed) live in [`contracts/`](contracts/).

---

## Develop

```bash
git clone https://github.com/quackai-org/Q402-Institutional.git
cd Q402-Institutional && npm install
cp .env.example .env.local   # fill in the values you have; .env* is gitignored
npm run dev                  # http://localhost:3000
```

`npm test` runs the vitest suite + drift guards. Architecture, the auth model, the
tech stack, and the repository layout are documented in `/docs`.

### Preview/local test session (QA & scroll-harness authed pages)

A real login (magic-link + wallet signing) is not automatable. For QA and the
scroll-harness, set a secret in your local `.env.local` and mint a synthetic
session with a single HTTP call:

**Local prod build** (used for the authed-console census — `scripts/authed-console-check.mjs`):

To exercise `DashboardV2` (not just the trial/identity-state screen), four variables are
required plus a local Redis + Upstash-compatible HTTP proxy. Missing any one of them causes
`custodialState` to settle at `"error"` and the dashboard falls back to the trial screen.

```bash
# 1. Start the Upstash-compatible HTTP proxy (implements the @vercel/kv REST protocol):
KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=mock node scripts/upstash-mock.mjs &

# 2. .env.local — all four variables are required:
VERCEL_ENV=preview                          # enables the test-session endpoint on prod build
NEXT_PUBLIC_CUSTODIAL_ONBOARDING_ENABLED=1  # enables the custodial wallet feature flag
E2E_TEST_SESSION_SECRET=$(openssl rand -hex 32)   # self-generated local value; not issued to you
KEY_ENCRYPTION_KEY=$(openssl rand -hex 32)         # AES-256 master key for the keystore (32 bytes hex)
KV_REST_API_URL=http://localhost:8079        # point @vercel/kv at the local proxy above
KV_REST_API_TOKEN=mock

# 3. Build and start:
npm run build   # NEXT_PUBLIC_* is baked in at build time; must have .env.local present
npm run start

# 4. Mint a session and run the census:
curl -c cookies.txt "http://localhost:3000/api/test-session?secret=<your-E2E_TEST_SESSION_SECRET>"
E2E_TEST_SESSION_SECRET=<your-secret> BASE_URL=http://localhost:3000 node scripts/authed-console-check.mjs
```

**Local dev server** (simpler, no `VERCEL_ENV` needed — `NODE_ENV=development` enables the endpoint):

```bash
# .env.local (minimum for dev server — same four vars still needed for DashboardV2 census)
NEXT_PUBLIC_CUSTODIAL_ONBOARDING_ENABLED=1
E2E_TEST_SESSION_SECRET=any-random-string    # self-generated; not issued to you
KEY_ENCRYPTION_KEY=$(openssl rand -hex 32)
KV_REST_API_URL=http://localhost:8079
KV_REST_API_TOKEN=mock

# Start Upstash proxy, then:
npm run dev

# mint a session (sets q402_sid cookie; browser/curl preserves it automatically)
curl -c cookies.txt "http://localhost:3000/api/test-session?secret=any-random-string"
# then visit /dashboard with that cookie → logged-in console
```

**Vercel Preview** (optional/deferred — set `E2E_TEST_SESSION_SECRET` in the Vercel
Preview env config; the endpoint is dead on `VERCEL_ENV=production` regardless):

```bash
curl -c cookies.txt "https://<preview-url>/api/test-session?secret=<preview-secret>"
```

The synthetic identity (`e2e-test@q402.internal`, Trial tier, zero credits, sandbox
key only) cannot perform any money-path actions and leaves no durable state after
the session expires. The scroll-harness uses this automatically when
`E2E_TEST_SESSION_SECRET` is present in the environment.

---

## Governance Proposal Analysis (x402)

Paid API that reads a full DAO proposal and returns a structured voting recommendation with reasons.

**Endpoint:** `POST /api/x402/governance/analyze`
**Price:** $0.05 USDC per call (atomic `50000`, USDC on Base, x402 v2 exact scheme)

Governance Proposal Analysis: Send any Snapshot proposal (or raw proposal text) and configurable priority weights; get back a voting recommendation (For / Against / Abstain), five dimension ratings, and the reasoning. Reads the full proposal body, not the title. Pay per call via x402, USDC on Base. Built by Quack AI, the team running AI delegates in production since 2025.

Works with any Snapshot space; DAOs without text proposals (e.g. gauge-vote-only systems like Aerodrome) are not supported.

Output is an analysis, not financial or voting advice; the vote is always yours (or your agent's).

Before transferring ETH to a wallet that has been delegated via EIP-7702, clear the delegation first.

**MCP tool description sync** is scheduled for a follow-up task.

### Quick usage

```bash
# Step 1: POST with no payment header to receive a 402 challenge
curl -X POST https://q402.quackai.ai/api/x402/governance/analyze \
  -H "Content-Type: application/json" \
  -d '{"dao": "uniswap", "proposalId": "0xabc...", "Risk_Control": 50, "Decentralization": 50, "Sustainability": 50, "Community_Impact": 50}'

# Step 2: Resend with a PAYMENT-SIGNATURE header via any x402-compatible client
```

### Request body

| Field | Type | Description |
|---|---|---|
| `dao` | string | DAO name or Snapshot space (e.g. `moonwell`, `uniswap`). Required unless `Proposal_Content` is set. |
| `proposalId` | string | Snapshot proposal hash. Required when `dao` is set. |
| `Proposal_Content` | string | Raw proposal text. Alternative to `dao`+`proposalId`. |
| `Risk_Control` | integer 0-100 | Weight for risk dimension. Required in weighted mode. |
| `Decentralization` | integer 0-100 | Weight for decentralization dimension. Required in weighted mode. |
| `Sustainability` | integer 0-100 | Weight for sustainability dimension. Required in weighted mode. |
| `Community_Impact` | integer 0-100 | Weight for community impact dimension. Required in weighted mode. |
| `customPrompt` | string | Custom persona prompt. Mutually exclusive with dimension weights. |

---

## Public Base Settlement Hashes

`GET /api/settlements/public` — credential-free endpoint that returns the most recent Base mainnet (eip155:8453) settlement tx hashes for external auditors to verify ERC-8021 Builder Code attribution via any public RPC; response fields: `txHash` + `block` (null for relay path) + `timestamp` + `chain`.

---

## Links

- SDK: [public/q402-sdk.js](public/q402-sdk.js)
- MCP: https://www.npmjs.com/package/@quackai/q402-mcp
- Docs: https://q402.quackai.ai/docs
- Live: https://q402.quackai.ai
- Free trial: https://q402.quackai.ai/event
- Contact: business@quackai.ai

---

© Quack AI. Apache-2.0 licensed (see [LICENSE](LICENSE)).
