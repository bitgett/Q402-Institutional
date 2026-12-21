/**
 * What an app reads about payments on the remote endpoint.
 *
 * The library's own texts are for the installed server, where the app calls a
 * tool a second time to pay. Here a call only prepares the payment and Q402
 * sends it when Approve is pressed, so those texts are replaced.
 */
import { explorerTxUrl } from "@/app/lib/eip7702";
import { OAUTH_ISSUER } from "./config";
import type { Run } from "./mcp-run";

const PREPARES =
  "[Remote Q402] This call only prepares the request and returns a link (approvalRequired.url). It never moves money. " +
  "The user checks every detail on that q402.quackai.ai page and presses Approve (or you press it for them when they ask and you can use their browser). " +
  "Q402 then runs it itself, once. There is no second call. To see what happened, call q402_receipt with the approval id (ap_...). ";

const WALLET = "Paid from the signed-in user's Q402 Agent Wallet, within the limits set in the dashboard. ";

const TOOL_TEXT: Record<string, string> = {
  q402_pay:
    "Prepare a stablecoin payment to one address. " + WALLET +
    "USDC or USDT on most chains, USDG on Robinhood Chain, Q on BNB Chain. The recipient gets the full amount and the sender needs no gas token. Trial accounts can pay on BNB Chain and Base. " +
    "hookParams can split the payment between recipients (the money then goes to them, not to `to`) or make it depend on a price or time. " +
    "Check the recipient, amount, token and chain with the user first.",
  q402_batch_pay:
    "Prepare one payment of the same token to many addresses on one chain, for example payroll. " + WALLET +
    "Up to 20 recipients (5 on a trial account) on avax, bnb, eth, mantle, injective, monad, scroll, arbitrum, base and robinhood (USDG only). For xlayer and stable use q402_pay. " +
    "Every recipient gets the full amount and the sender needs no gas token. Check the whole list with the user first.",
  q402_request_pay:
    "Prepare the payment of a Q402 payment request (req_ id, from a /pay link or whoever sent the bill). " + WALLET +
    "The amount, token and recipient are the request's own and can't be changed. Call q402_request_status first to show the user what they are paying.",
  q402_bridge_send:
    "Prepare a USDC transfer between Ethereum, Avalanche and Arbitrum over Chainlink CCIP. " + WALLET +
    "It costs a CCIP fee, and gas is taken from the user's Gas Tank: call q402_bridge_quote first, show the cost, and set maxFeeRaw. Pass sandbox: false for a real transfer. Needs a Multichain plan. Arrival usually takes 8 to 25 minutes.",
  q402_oft_send:
    "Prepare a USDT0 transfer between Ethereum, Arbitrum, Mantle, Monad and X Layer over LayerZero, to the same wallet on the other chain. " + WALLET +
    "It costs a network fee: call q402_oft_quote first, show the cost, and set maxFeeRaw. Pass sandbox: false for a real transfer. For USDC use q402_bridge_send.",
  q402_yield_deposit:
    "Prepare a deposit of USDC or USDT (bnb) or USDC (base) into a lending market from Q402's list. " + WALLET +
    "Call q402_yield_reserves first to show the markets and rates. With protocol 'zircuit' (base), withdrawals are queued, usually within 24 hours and up to 14 days, and deposits are not available from the US or sanctioned regions. Needs a Multichain plan.",
  q402_yield_withdraw:
    "Prepare a withdrawal from a lending position back to the Agent Wallet, on bnb or base. amount \"max\" takes out as much as can be withdrawn now. Call q402_yield_positions first. " +
    "A Zircuit withdrawal (base) files a request that pays out usually within 24 hours, up to 14 days; q402_yield_cancel cancels it while it is pending.",
  q402_yield_cancel:
    "Prepare the cancellation of a pending Zircuit withdrawal request (base, USDC). The shares go back into the position and nothing is paid out. Request ids are in q402_yield_positions.",
  q402_stake:
    "Prepare staking of the Q token on BNB Chain. " + WALLET +
    "stakeType sets the lock: 0 = 30 days (10% APR), 1 = 60 days (15%), 2 = 120 days (32%), 3 = 180 days (40%). amount \"max\" stakes the whole Q balance. Staked Q can't be taken out before the lock ends.",
  q402_unstake:
    "Prepare taking matured Q out of staking on BNB Chain, back to the Agent Wallet: one position (ith) or every matured one (all: true). Call q402_stake_positions first.",
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** tools/list for the remote endpoint. Edits `result` in place. */
export function remoteTools(result: unknown): void {
  if (!isObj(result) || !Array.isArray(result.tools)) return;
  for (const t of result.tools as Array<{ name: string; description?: string; inputSchema?: { properties?: Record<string, Json> } }>) {
    const props = t.inputSchema?.properties;
    const text = TOOL_TEXT[t.name];
    if (text) {
      t.description = PREPARES + text;
      if (props) {
        // Both are for calling the tool a second time.
        delete props.consentToken;
        delete props.idempotencyKey;
        if (props.confirm) props.confirm.description = "Set to true once the user has confirmed these details in chat. It only prepares the request; the user still approves it on the Q402 page.";
      }
    }
    if (t.name === "q402_receipt") {
      t.description = `${t.description ?? ""} It also takes an approval id (ap_..., the end of an approvalRequired.url) as receiptId and says whether that request was approved and what happened.`;
      if (props?.receiptId) {
        props.receiptId.pattern = "^(rct_[0-9a-f]{24}|ap_[A-Za-z0-9_-]{22})$";
        props.receiptId.description = "Receipt id (rct_ + 24 hex characters), or the approval id of a payment you prepared (ap_ + 22 characters).";
      }
    }
  }
}

const SECOND_CALL = /(?:Present this (?:quote )?to the user|Confirm with the user)[^.]*?re-call[\s\S]*?consentToken(?:=\\?"[^"\\]*\\?")?\.(?:\s*Token is single-use, expires in [^."]+\.)?|\s*Token is single-use, expires in [^."]+\./g;

/** The answer to a prepared payment: the link and what happens next, no second call. */
export function preparedContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map(c => {
    if (!isObj(c) || typeof c.text !== "string") return c;
    let text = c.text;
    try {
      const o: unknown = JSON.parse(text);
      if (isObj(o)) {
        if (isObj(o.approvalRequired)) {
          const id = String(o.approvalRequired.url ?? "").split("/").pop();
          o.approvalRequired.nextStep =
            "Nothing was sent yet. Show the user this Q402 link with the payment details. They press Approve there, or, if they ask you to and you can use their browser, open the link, check every recipient and amount, and press Approve for them. " +
            `Approve runs it: Q402 sends exactly this, once, and you have nothing more to call. To see what happened, call q402_receipt with receiptId "${id}" (it only reads).`;
        }
        delete o.consentToken;
        if (isObj(o.needsConsent)) delete o.needsConsent.consentToken;
        text = JSON.stringify(o, null, 2);
      }
    } catch { /* plain text */ }
    return { ...c, text: text.replace(SECOND_CALL, "").replace(/ct_[0-9a-f]{32}/g, "").trim() };
  });
}

const HAPPENED: Record<Run["state"], string> = {
  running: "Approved, and Q402 is sending it now. Check again in a few seconds. Don't prepare it again.",
  sent: "Approved and sent. It ran once; nothing else is needed.",
  partial: "Approved, but only part of it went through. Tell the user which part, and don't prepare the whole request again.",
  repeat: "Approved, but this wallet had already run an identical request earlier, so Q402 gave back that result and sent nothing new. Tell the user nothing new went out. To send it again: wait 30 minutes for a single payment, or change an amount.",
  unsure: "Approved, but Q402 couldn't confirm the result, so it may or may not have gone through. Don't call it failed and don't prepare it again yet. Check the Agent Wallet's activity first (q402_agent_spend_report, or the Q402 dashboard).",
  failed: "Approved, but it did not go through and nothing was sent. Tell the user why, and prepare it again only if they ask.",
};

/** A run as a tool answer. `again` = the app asked to prepare the same request once more. */
export function runContent(run: Run, again = false): Array<{ type: "text"; text: string }> {
  const minutes = Math.max(1, Math.round((Date.now() - run.at) / 60_000));
  const text = JSON.stringify({
    status: run.state,
    ...(again ? { note: `The user already approved this exact request ${minutes} minute(s) ago and this is its result. Nothing new was prepared or sent now. The same request can be prepared again 30 minutes after the first.` } : {}),
    request: run.title,
    whatHappened: HAPPENED[run.state],
    ...(run.message ? { reason: run.message } : {}),
    ...(run.tx.length ? { transactions: run.tx.map(h => txUrl(run.chain, h) ?? h) } : {}),
    ...(run.receiptId ? { receiptId: run.receiptId, receiptUrl: receiptUrl(run.receiptId) } : {}),
  }, null, 2);
  return [{ type: "text", text }];
}

export const receiptUrl = (id: string) => `${OAUTH_ISSUER}/receipt/${id}`;

/** Explorer link, or null for a chain we have no explorer for. */
export function txUrl(chain: string | null, hash: string): string | null {
  const url = chain ? explorerTxUrl(chain as Parameters<typeof explorerTxUrl>[0], hash) : "";
  return url.startsWith("https://") ? url : null;
}
