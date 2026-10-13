#!/usr/bin/env node
/**
 * ci-watchdog.mjs
 * Watches Q402-Institutional main CI health and fires a Telegram alert when
 * the branch has been continuously red for > 24 hours.
 *
 * Only Node.js built-in modules are used — mirrors check-chain-copy.mjs style.
 *
 * Exports:
 *   evaluate({ runs, jobsByRun, now, priorState }) → EvalResult
 *     Pure function; no network, no env reads, no side effects.
 *     Used directly by unit tests and called by the run() runner below.
 *
 * Usage (GitHub Actions): node scripts/ci-watchdog.mjs
 *   Reads STATE_FILE (default: .ci-watchdog-state.json) for prior run state,
 *   sends Telegram if warranted, writes updated state back.
 */
import { readFileSync, writeFileSync, existsSync } from "fs";

// ---------------------------------------------------------------------------
// Types (JSDoc only — keeps this a .mjs with no TS dependency)
// ---------------------------------------------------------------------------
/**
 * @typedef {{ id: number|string, conclusion: string|null, created_at: string, html_url: string }} Run
 * @typedef {{ id: number|string, name: string, conclusion: string|null, steps?: Step[] }} Job
 * @typedef {{ name: string, conclusion: string|null }} Step
 * @typedef {{ alerted: boolean, streakStartRunId: number|string|null }} State
 * @typedef {{
 *   status: 'green'|'red'|'unknown',
 *   streakStartedAt: number|null,
 *   durationHours: number,
 *   shouldAlert: boolean,
 *   shouldRecover: boolean,
 *   message: string|null,
 *   newState: State,
 * }} EvalResult
 */

// ---------------------------------------------------------------------------
// Pure evaluation function (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Evaluate CI health and decide whether to alert or recover.
 *
 * @param {{ runs: Run[], jobsByRun: Record<string|number, Job[]>, now: number, priorState: State }} params
 * @returns {EvalResult}
 */
export function evaluate({ runs, jobsByRun, now, priorState }) {
  const prior = priorState ?? { alerted: false, streakStartRunId: null };

  // Only consider runs with a definitive outcome.
  const completed = (runs ?? []).filter((r) => r.conclusion !== null && r.conclusion !== "");

  if (completed.length === 0) {
    return {
      status: "unknown",
      streakStartedAt: null,
      durationHours: 0,
      shouldAlert: false,
      shouldRecover: false,
      message: null,
      newState: prior,
    };
  }

  const latest = completed[0];

  // --- Recovery path ---
  if (latest.conclusion === "success") {
    const shouldRecover = prior.alerted === true;
    return {
      status: "green",
      streakStartedAt: null,
      durationHours: 0,
      shouldAlert: false,
      shouldRecover,
      message: shouldRecover
        ? "✅ Q402-Institutional main CI 已恢复绿色。Streak 计数清零。"
        : null,
      newState: { alerted: false, streakStartRunId: null },
    };
  }

  // --- Red path: walk backwards to find unbroken failure streak ---
  // Streak start = oldest run in the continuous failure chain from latest.
  let streakStart = completed[0];
  for (let i = 1; i < completed.length; i++) {
    if (completed[i].conclusion === "failure") {
      streakStart = completed[i];
    } else {
      break;
    }
  }

  const streakStartedAt = new Date(streakStart.created_at).getTime();
  const durationMs = now - streakStartedAt;
  const durationHours = durationMs / 3_600_000;
  const durationStr = formatDuration(durationHours);

  // Collect failed step names from the latest run.
  // Prefer step-level names (e.g. "Vitest") over top-level job names because
  // the job name ("lint + test + build + audit") is a bucket; step names are
  // more actionable. For each failed job, use its failed steps when present;
  // fall back to the job name. Also scan steps of passing jobs as a last resort
  // (defensive: the API can sometimes report a passing job with a failing step).
  const jobs = jobsByRun[latest.id] ?? [];
  const failedNames = /** @type {string[]} */ ([]);
  for (const job of jobs) {
    const failedSteps = (job.steps ?? []).filter((s) => s.conclusion === "failure");
    if (failedSteps.length > 0) {
      for (const step of failedSteps) failedNames.push(step.name);
    } else if (job.conclusion === "failure") {
      failedNames.push(job.name);
    }
  }
  const failedLabel = failedNames.length > 0 ? failedNames.join(", ") : "unknown step";

  // Alert once per streak: same streak → don't re-fire.
  // String() comparison handles numeric vs string IDs safely.
  const sameStreak =
    prior.alerted && String(prior.streakStartRunId) === String(streakStart.id);
  const shouldAlert = durationHours > 24 && !sameStreak;

  const message = shouldAlert
    ? `🚨 Q402-Institutional main CI 已连续红 ${durationStr}。\n失败步骤: ${failedLabel}\nRun: ${latest.html_url}`
    : null;

  return {
    status: "red",
    streakStartedAt,
    durationHours,
    shouldAlert,
    shouldRecover: false,
    message,
    newState: shouldAlert
      ? { alerted: true, streakStartRunId: streakStart.id }
      : prior,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** @param {number} hours */
function formatDuration(hours) {
  const days = Math.floor(hours / 24);
  const remainHours = Math.round(hours % 24);
  if (days === 0) return `${Math.round(hours)} 小时`;
  if (remainHours === 0) return `${days} 天`;
  return `${days} 天 ${remainHours} 小时`;
}

// ---------------------------------------------------------------------------
// Thin runner (only executes when this file is the entry-point)
// ---------------------------------------------------------------------------

// ESM equivalent of "if __name__ == '__main__'"
const isMain = process.argv[1] && new URL(process.argv[1], "file://").href ===
  new URL(import.meta.url).href;

if (isMain) {
  await run();
}

async function run() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY ?? "quackai-org/Q402-Institutional";
  const tgToken = process.env.TELEGRAM_BOT_TOKEN;
  const tgChatId = process.env.TELEGRAM_CHAT_ID;
  const stateFile = process.env.WATCHDOG_STATE_FILE ?? ".ci-watchdog-state.json";

  if (!token) {
    console.error("ci-watchdog: GITHUB_TOKEN is not set; aborting.");
    process.exit(1);
  }

  // Load prior state (missing file = first run).
  let priorState = { alerted: false, streakStartRunId: null };
  if (existsSync(stateFile)) {
    try {
      priorState = JSON.parse(readFileSync(stateFile, "utf8"));
    } catch {
      // Corrupt cache → treat as fresh.
    }
  }

  // Fetch recent completed runs on main.
  const runsUrl = `https://api.github.com/repos/${repo}/actions/runs?branch=main&status=completed&per_page=30`;
  const runsRes = await ghFetch(token, runsUrl);
  if (!runsRes.ok) {
    console.error(`ci-watchdog: failed to fetch runs (${runsRes.status})`);
    process.exit(1);
  }
  const { workflow_runs: runs } = await runsRes.json();

  // Fetch jobs for the latest run only (for step names).
  /** @type {Record<string|number, Job[]>} */
  const jobsByRun = {};
  if (runs.length > 0) {
    const latestId = runs[0].id;
    const jobsRes = await ghFetch(token, `https://api.github.com/repos/${repo}/actions/runs/${latestId}/jobs`);
    if (jobsRes.ok) {
      const { jobs } = await jobsRes.json();
      jobsByRun[latestId] = jobs;
    }
  }

  const result = evaluate({ runs, jobsByRun, now: Date.now(), priorState });

  console.log(
    `ci-watchdog: status=${result.status} durationHours=${result.durationHours.toFixed(1)}` +
    ` shouldAlert=${result.shouldAlert} shouldRecover=${result.shouldRecover}`,
  );

  // Send Telegram if we have something to say.
  if ((result.shouldAlert || result.shouldRecover) && result.message) {
    await sendTelegram(tgToken, tgChatId, result.message);
  }

  // Persist new state.
  writeFileSync(stateFile, JSON.stringify(result.newState, null, 2));
  console.log("ci-watchdog: state saved →", JSON.stringify(result.newState));
}

/**
 * @param {string} token
 * @param {string} url
 */
async function ghFetch(token, url) {
  return fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
}

/**
 * Mirrors the sendMessage shape used in app/lib/ops-alerts.ts.
 * No-op if credentials are unset; never throws.
 *
 * @param {string|undefined} token
 * @param {string|undefined} chatId
 * @param {string} message
 */
async function sendTelegram(token, chatId, message) {
  if (!token || !chatId) {
    console.log("ci-watchdog: Telegram credentials not configured — skipping send.");
    return;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: "HTML",
      }),
    });
    if (!res.ok) {
      console.error(`ci-watchdog: Telegram send failed (${res.status})`);
    } else {
      console.log("ci-watchdog: Telegram alert sent.");
    }
  } catch (err) {
    console.error("ci-watchdog: Telegram send threw:", err);
  }
}
