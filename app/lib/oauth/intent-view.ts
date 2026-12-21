/**
 * What the approval page shows for a stored remote-MCP intent.
 *
 * One renderer per action the remote server can ask for. Amounts are shown
 * in human units with their token, every recipient is listed with what it
 * actually receives, and anything we don't recognise returns null so the
 * page shows no Approve button at all (audit round 3: a generic key/value
 * dump hid that `to` gets nothing when a payment is split, and printed
 * bridge amounts in raw 6-decimal units).
 *
 * All values here are untrusted (they came through the AI). Every string is
 * HTML-escaped by the caller; this module only returns plain text.
 */

export interface IntentRow {
  label: string;
  value: string;
  /** Visually stronger: where money goes and how much. */
  strong?: boolean;
}

export interface IntentView {
  title: string;
  rows: IntentRow[];
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const DEC = /^\d+(\.\d+)?$/;
const RAW = /^\d+$/;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const addr = (v: unknown): string | null => (typeof v === "string" && ADDR.test(v) ? v.toLowerCase() : null);
const dec = (v: unknown): string | null => (typeof v === "string" && DEC.test(v) ? v : null);
/** The library's canonical intent stores numbers as strings ("9900"). */
const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** Raw integer units → decimal string, e.g. ("25000000", 6) → "25". */
export function fromRaw(raw: string, decimals: number): string {
  const s = raw.replace(/^0+(?=\d)/, "").padStart(decimals + 1, "0");
  const whole = s.slice(0, -decimals).replace(/^0+(?=\d)/, "");
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/** Past 6 decimals the server's rounding can differ by a few base units. */
function shown(exact: string): string {
  const [w, f = ""] = exact.split(".");
  if (f.length <= 6) return exact;
  const cut = f.slice(0, 6).replace(/0+$/, "");
  return `about ${cut ? `${w}.${cut}` : w}`;
}

/** Exact leg amount without floating point: amount * bps / 10000. */
function legAmount(amount: string, bps: number): string {
  const [w, f = ""] = amount.split(".");
  const scale = f.length + 4;
  const units = BigInt(w + f) * BigInt(bps);
  return fromRaw(units.toString(), scale);
}

const CHAINS: Record<string, string> = {
  bnb: "BNB Chain", eth: "Ethereum", avax: "Avalanche", arbitrum: "Arbitrum", base: "Base", xlayer: "X Layer",
  stable: "Stable", mantle: "Mantle", injective: "Injective", monad: "Monad", scroll: "Scroll", polygon: "Polygon",
  optimism: "Optimism", robinhood: "Robinhood Chain",
};
const chainName = (v: unknown): string | null => {
  const s = str(v);
  if (!s || !/^[a-z0-9-]{1,24}$/.test(s)) return null;
  return CHAINS[s] ?? s;
};

const walletRow = (v: unknown): IntentRow | null => {
  if (v === undefined || v === null || v === "") return { label: "From", value: "Your default Agent Wallet" };
  const a = addr(v);
  return a ? { label: "From Agent Wallet", value: a } : null;
};

const STAKE_TIERS: Record<number, string> = { 0: "30-day lock", 1: "60-day lock", 2: "120-day lock", 3: "180-day lock" };

function payView(o: Record<string, unknown>): IntentView | null {
  const amount = dec(o.amount);
  const token = str(o.token);
  const chain = chainName(o.chain);
  const to = addr(o.to);
  const from = walletRow(o.wid);
  if (!amount || !token || !/^[A-Z0-9]{1,10}$/.test(token) || !chain || !to || !from) return null;
  const rows: IntentRow[] = [{ label: "Amount", value: `${amount} ${token}`, strong: true }, { label: "Chain", value: chain }];
  const oneLegToSelf =
    Array.isArray(o.splits) && o.splits.length === 1 && addr((o.splits[0] as { r?: unknown })?.r) === to && int((o.splits[0] as { bps?: unknown })?.bps) === 10_000;
  if (o.splits !== undefined && !oneLegToSelf) {
    if (!Array.isArray(o.splits) || o.splits.length === 0 || o.splits.length > 10) return null;
    rows.push({ label: "To", value: `${to} is NOT paid directly. The money goes to these recipients:`, strong: true });
    let total = 0;
    for (const leg of o.splits as unknown[]) {
      const l = leg as { r?: unknown; bps?: unknown };
      const r = addr(l?.r);
      const bps = int(l?.bps);
      if (!r || bps === null || bps === 0 || bps > 10_000) return null;
      total += bps;
      rows.push({ label: `Gets ${(bps / 100).toFixed(2)}%`, value: `${r} receives ${shown(legAmount(amount, bps))} ${token}`, strong: true });
    }
    if (total !== 10_000) return null;
  } else {
    rows.push({ label: "To", value: to, strong: true });
  }
  if (o.cond !== undefined) {
    const c = o.cond as { kind?: unknown; op?: unknown; value?: unknown; feed?: unknown } | null;
    const op = str(c?.op);
    const value = str(c?.value) ?? (typeof c?.value === "number" ? String(c.value) : null);
    if (!c || !op || !/^(>=|<=|>|<|after|before)$/.test(op) || !value || !/^-?\d+(\.\d+)?$/.test(value)) return null;
    if (c.kind === "price") {
      const feed = str(c.feed);
      if (!feed || !/^[A-Za-z0-9]{1,12}\/[A-Za-z0-9]{1,12}$/.test(feed)) return null;
      rows.push({ label: "Only if", value: `${feed} price ${op} ${value}` });
    } else if (c.kind === "timestamp") {
      const when = new Date(Number(value) * 1000);
      if (Number.isNaN(when.getTime())) return null;
      rows.push({ label: "Only if", value: `time is ${op} ${when.toISOString().replace(".000Z", "Z")}` });
    } else {
      return null;
    }
  }
  if (o.ragent !== undefined) {
    const ag = str(o.ragent);
    if (!ag || !/^(?:[A-Za-z0-9-]{1,32}:){0,3}\d{1,78}$/.test(ag)) return null;
    rows.push({ label: "Recipient agent", value: ag });
  }
  rows.push(from);
  const rail = str(o.rail);
  if (rail && rail !== "q402") rows.push({ label: "Rail", value: rail });
  const ks = str(o.ks);
  if (ks && ks !== "auto") rows.push({ label: "API key", value: ks });
  return { title: `Send ${amount} ${token}`, rows };
}

function batchView(o: Record<string, unknown>): IntentView | null {
  const token = str(o.token);
  const chain = chainName(o.chain);
  const from = walletRow(o.wid);
  if (!token || !/^[A-Z0-9]{1,10}$/.test(token) || !chain || !from || !Array.isArray(o.recipients)) return null;
  const list = o.recipients as unknown[];
  if (list.length === 0 || list.length > 50) return null;
  const rows: IntentRow[] = [{ label: "Chain", value: chain }];
  let totalUnits = 0n;
  let scale = 0;
  const legs: Array<{ to: string; amount: string }> = [];
  for (const item of list) {
    const r = item as { to?: unknown; amount?: unknown };
    const to = addr(r?.to);
    const amount = dec(r?.amount);
    if (!to || !amount) return null;
    legs.push({ to, amount });
    scale = Math.max(scale, (amount.split(".")[1] ?? "").length);
  }
  for (const l of legs) {
    const [w, f = ""] = l.amount.split(".");
    totalUnits += BigInt(w + f.padEnd(scale, "0"));
  }
  const total = scale ? fromRaw(totalUnits.toString(), scale) : totalUnits.toString();
  rows.unshift({ label: "Total", value: `${total} ${token} to ${legs.length} recipient${legs.length === 1 ? "" : "s"}`, strong: true });
  legs.forEach((l, i) => rows.push({ label: `Recipient ${i + 1}`, value: `${l.to} receives ${l.amount} ${token}`, strong: true }));
  rows.push(from);
  const ks = str(o.ks);
  if (ks && ks !== "auto") rows.push({ label: "API key", value: ks });
  return { title: `Send ${total} ${token} to ${legs.length} recipient${legs.length === 1 ? "" : "s"}`, rows };
}

function requestPayView(o: Record<string, unknown>): IntentView | null {
  const id = str(o.requestId);
  const amount = dec(o.amount);
  const token = str(o.token);
  const chain = chainName(o.chain);
  const to = addr(o.to);
  const from = walletRow(o.wid);
  if (!id || !/^req_[0-9a-f]{24}$/.test(id) || !amount || !token || !/^[A-Z0-9]{1,10}$/.test(token) || !chain || !to || !from) return null;
  return {
    title: `Pay ${amount} ${token} for request ${id}`,
    rows: [
      { label: "Amount", value: `${amount} ${token}`, strong: true },
      { label: "To", value: to, strong: true },
      { label: "Chain", value: chain },
      { label: "Request", value: id },
      from,
    ],
  };
}

function bridgeView(o: Record<string, unknown>, kind: "bridge" | "oft"): IntentView | null {
  const raw = str(o.amount);
  const src = chainName(o.src);
  const dst = chainName(o.dst);
  const from = walletRow(o.wid);
  if (!raw || !RAW.test(raw) || !src || !dst || !from) return null;
  const token = kind === "bridge" ? "USDC" : "USDT0";
  const human = fromRaw(raw, 6);
  const claimed = str(kind === "bridge" ? o.usdc : o.usdt0);
  if (claimed !== null && claimed !== human) return null;
  const rows: IntentRow[] = [
    { label: "Amount", value: `${human} ${token}`, strong: true },
    { label: "From chain", value: src },
    { label: "To chain", value: dst },
    { label: "Arrives at", value: `the same Agent Wallet on ${dst}`, strong: true },
    from,
  ];
  let feeUnit = "native gas token";
  if (kind === "bridge") {
    const ft = str(o.feeToken);
    if (ft !== "native" && ft !== "LINK") return null;
    feeUnit = ft === "LINK" ? "LINK" : feeUnit;
    rows.push({ label: "Fee paid in", value: ft === "LINK" ? "LINK" : "the chain's native gas token" });
  }
  // The fee is quoted again when it runs: approve the most it can be.
  const mf = str(o.maxFeeRaw);
  if (!mf || !RAW.test(mf)) return null;
  rows.push({ label: "Fee, at most", value: `${fromRaw(mf, 18)} ${feeUnit}`, strong: true });
  return { title: `Bridge ${human} ${token} from ${src} to ${dst}`, rows };
}

function yieldView(o: Record<string, unknown>, kind: "deposit" | "withdraw"): IntentView | null {
  const amount = kind === "withdraw" && o.amount === "max" ? "max" : dec(o.amount);
  const token = str(o.token);
  const chain = chainName(o.chain);
  const from = walletRow(o.walletId);
  const protocol = o.protocol === null || o.protocol === undefined ? null : str(o.protocol);
  if (!amount || !token || !/^[A-Z0-9]{1,10}$/.test(token) || !chain || !from) return null;
  if (protocol !== null && !/^[a-z0-9-]{1,32}$/.test(protocol)) return null;
  const venue = protocol ?? "the yield venue";
  const what = amount === "max" ? `as much ${token} as can be withdrawn` : `${amount} ${token}`;
  return {
    title: kind === "deposit" ? `Deposit ${what} into ${venue}` : `Withdraw ${what} from ${venue}`,
    rows: [
      { label: "Amount", value: what, strong: true },
      { label: kind === "deposit" ? "Into" : "From", value: `${venue} on ${chain}` },
      kind === "deposit"
        ? { label: "Owned by", value: "your Agent Wallet (you can withdraw it later)" }
        : { label: "Funds return to", value: "your Agent Wallet" },
      from,
    ],
  };
}

function yieldCancelView(o: Record<string, unknown>): IntentView | null {
  const chain = chainName(o.chain);
  const id = str(o.requestId) ?? (typeof o.requestId === "number" ? String(o.requestId) : null);
  const from = walletRow(o.walletId);
  if (!chain || !id || !/^[A-Za-z0-9_-]{1,80}$/.test(id) || !from) return null;
  return {
    title: `Cancel withdrawal request ${id}`,
    rows: [
      { label: "Request", value: id, strong: true },
      { label: "Venue", value: `${str(o.protocol) ?? "zircuit"} on ${chain}` },
      from,
    ],
  };
}

function stakeView(o: Record<string, unknown>): IntentView | null {
  const st = int(o.stakeType);
  const tier = st === null ? undefined : STAKE_TIERS[st];
  const from = walletRow(o.walletId);
  if (!tier || !from) return null;
  let what: string;
  if (o.amount === "max") {
    const cap = dec(o.cap);
    if (!cap) return null;
    what = `all your Q, up to ${cap} Q`;
  } else {
    const a = dec(o.amount);
    if (!a) return null;
    what = `${a} Q`;
  }
  return {
    title: `Stake ${what} (${tier})`,
    rows: [
      { label: "Amount", value: what, strong: true },
      { label: "Lock", value: `${tier}. You can't take it out before the lock ends.`, strong: true },
      { label: "Chain", value: "BNB Chain" },
      from,
    ],
  };
}

function unstakeView(o: Record<string, unknown>, all: boolean): IntentView | null {
  const from = walletRow(o.walletId);
  if (!from) return null;
  if (all) {
    const iths = Array.isArray(o.iths) ? o.iths.map(int) : [];
    if (iths.length === 0 || iths.length > 100 || iths.some(n => n === null)) return null;
    return {
      title: `Unstake ${iths.length} matured position${iths.length === 1 ? "" : "s"}`,
      rows: [{ label: "Positions", value: iths.join(", "), strong: true }, { label: "Chain", value: "BNB Chain" }, from],
    };
  }
  const ith = int(o.ith);
  if (ith === null) return null;
  return {
    title: `Unstake position ${ith}`,
    rows: [{ label: "Position", value: String(ith), strong: true }, { label: "Chain", value: "BNB Chain" }, from],
  };
}

/** null = unknown action or anything unexpected: show it, but never offer Approve. */
export function intentView(json: string): IntentView | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  try {
    switch (o.t) {
      case "pay": return payView(o);
      case "batch": return batchView(o);
      case "request_pay": return requestPayView(o);
      case "bridge": return bridgeView(o, "bridge");
      case "oft": return bridgeView(o, "oft");
      case "yield-deposit": return yieldView(o, "deposit");
      case "yield-withdraw": return yieldView(o, "withdraw");
      case "yield-cancel": return yieldCancelView(o);
      case "q-stake": return stakeView(o);
      case "q-unstake": return unstakeView(o, false);
      case "q-unstake-all": return unstakeView(o, true);
      default: return null;
    }
  } catch {
    return null;
  }
}
