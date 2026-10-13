/**
 * ci-watchdog.test.ts
 *
 * Unit tests for the pure `evaluate` function in scripts/ci-watchdog.mjs.
 * All tests use synthetic fixtures; no network calls, no env reads.
 *
 * AC-6 fixture: replays the 2026-09-24 main failure scenario —
 * a streak starting > 24 h before `now`, with a Vitest / lint failure step.
 */
import { describe, it, expect } from "vitest";
import { evaluate } from "../scripts/ci-watchdog.mjs";

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function makeRun(
  id: number,
  conclusion: string | null,
  createdAt: string,
  htmlUrl = `https://github.com/quackai-org/Q402-Institutional/actions/runs/${id}`,
) {
  return { id, conclusion, created_at: createdAt, html_url: htmlUrl };
}

function makeJob(
  id: number,
  name: string,
  conclusion: string | null,
  failedSteps: string[] = [],
) {
  return {
    id,
    name,
    conclusion,
    steps: failedSteps.map((s) => ({ name: s, conclusion: "failure" })),
  };
}

const NOW_2026_09_25 = new Date("2026-09-25T12:00:00Z").getTime(); // ~26 h after streak start

// ---------------------------------------------------------------------------
// AC-6: 2026-09-24 main failure fixture
// Two consecutive failure runs; streak started > 24 h before "now".
// ---------------------------------------------------------------------------

const FIXTURE_RUNS_AC6 = [
  // Latest run: still failing
  makeRun(9002, "failure", "2026-09-25T08:00:00Z",
    "https://github.com/quackai-org/Q402-Institutional/actions/runs/9002"),
  // Earlier run: also failing (streak start — created >24h before NOW_2026_09_25)
  makeRun(9001, "failure", "2026-09-24T09:30:00Z",
    "https://github.com/quackai-org/Q402-Institutional/actions/runs/9001"),
  // Prior success (streak begins here)
  makeRun(9000, "success", "2026-09-24T07:00:00Z",
    "https://github.com/quackai-org/Q402-Institutional/actions/runs/9000"),
];

const FIXTURE_JOBS_AC6 = {
  9002: [
    makeJob(101, "lint + test + build + audit", "failure", ["Vitest (full suite — no MCP block skips on CI)"]),
  ],
};

const PRIOR_STATE_FRESH = { alerted: false, streakStartRunId: null };

// ---------------------------------------------------------------------------
// AC-6 test — replays the 2026-09-24 failure
// ---------------------------------------------------------------------------

describe("evaluate — AC-6 fixture (2026-09-24 main failure)", () => {
  it("shouldAlert===true when streak >24h with Vitest failure", () => {
    const result = evaluate({
      runs: FIXTURE_RUNS_AC6,
      jobsByRun: FIXTURE_JOBS_AC6,
      now: NOW_2026_09_25,
      priorState: PRIOR_STATE_FRESH,
    });

    expect(result.shouldAlert).toBe(true);
    expect(result.status).toBe("red");
  });

  it("message contains the failed step name", () => {
    const result = evaluate({
      runs: FIXTURE_RUNS_AC6,
      jobsByRun: FIXTURE_JOBS_AC6,
      now: NOW_2026_09_25,
      priorState: PRIOR_STATE_FRESH,
    });

    expect(result.message).not.toBeNull();
    // AC-4(b): must include the failed step / job name
    expect(result.message).toContain("Vitest");
  });

  it("message contains the failing run html_url", () => {
    const result = evaluate({
      runs: FIXTURE_RUNS_AC6,
      jobsByRun: FIXTURE_JOBS_AC6,
      now: NOW_2026_09_25,
      priorState: PRIOR_STATE_FRESH,
    });

    // AC-4(c): must include the failing run's html_url
    expect(result.message).toContain(
      "https://github.com/quackai-org/Q402-Institutional/actions/runs/9002",
    );
  });

  it("message contains a human-readable duration", () => {
    const result = evaluate({
      runs: FIXTURE_RUNS_AC6,
      jobsByRun: FIXTURE_JOBS_AC6,
      now: NOW_2026_09_25,
      priorState: PRIOR_STATE_FRESH,
    });

    // AC-4(a): must include duration in hours or days
    expect(result.message).toMatch(/\d+\s*(小时|天)/);
  });
});

// ---------------------------------------------------------------------------
// AC-3: shouldAlert conditions
// ---------------------------------------------------------------------------

describe("evaluate — AC-3 conditions", () => {
  it("shouldAlert=false when streak is ≤24h", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [
      makeRun(1, "failure", "2026-10-13T02:00:00Z"), // 10h ago — under threshold
      makeRun(2, "success", "2026-10-12T22:00:00Z"),
    ];
    const result = evaluate({ runs, jobsByRun: {}, now, priorState: PRIOR_STATE_FRESH });
    expect(result.shouldAlert).toBe(false);
    expect(result.status).toBe("red");
    expect(result.durationHours).toBeLessThan(24);
  });

  it("shouldAlert=false when latest run=success", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [
      makeRun(1, "success", "2026-10-13T10:00:00Z"),
      makeRun(2, "failure", "2026-10-12T05:00:00Z"),
    ];
    const result = evaluate({ runs, jobsByRun: {}, now, priorState: PRIOR_STATE_FRESH });
    expect(result.shouldAlert).toBe(false);
    expect(result.status).toBe("green");
  });

  it("shouldAlert=true when streak just crossed 25h", () => {
    const streakStart = "2026-10-12T11:00:00Z";
    const now = new Date("2026-10-13T12:00:00Z").getTime(); // 25h later
    const runs = [
      makeRun(10, "failure", "2026-10-13T10:00:00Z"),
      makeRun(9,  "failure", streakStart),
      makeRun(8,  "success", "2026-10-12T09:00:00Z"),
    ];
    const result = evaluate({ runs, jobsByRun: {}, now, priorState: PRIOR_STATE_FRESH });
    expect(result.shouldAlert).toBe(true);
    expect(result.durationHours).toBeGreaterThan(24);
  });

  it("single-run blip does not alert if streak start ≤24h", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [
      makeRun(20, "failure", "2026-10-13T11:00:00Z"), // 1h ago — single failure
      makeRun(19, "success", "2026-10-13T09:00:00Z"),
    ];
    const result = evaluate({ runs, jobsByRun: {}, now, priorState: PRIOR_STATE_FRESH });
    expect(result.shouldAlert).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-5: de-duplication and recovery
// ---------------------------------------------------------------------------

describe("evaluate — AC-5 de-duplication and recovery", () => {
  it("does not re-alert for the same streak once alerted", () => {
    const streakStart = makeRun(30, "failure", "2026-10-11T10:00:00Z");
    const latestRun  = makeRun(31, "failure", "2026-10-13T10:00:00Z");
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const prior = { alerted: true, streakStartRunId: streakStart.id };

    const result = evaluate({
      runs: [latestRun, streakStart],
      jobsByRun: {},
      now,
      priorState: prior,
    });

    expect(result.shouldAlert).toBe(false);
    expect(result.message).toBeNull();
  });

  it("shouldRecover=true when latest=success and priorState.alerted=true", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [makeRun(40, "success", "2026-10-13T11:00:00Z")];
    const prior = { alerted: true, streakStartRunId: 39 };

    const result = evaluate({ runs, jobsByRun: {}, now, priorState: prior });

    expect(result.shouldRecover).toBe(true);
    expect(result.status).toBe("green");
    expect(result.newState).toMatchObject({ alerted: false, streakStartRunId: null });
  });

  it("shouldRecover=false when latest=success and was never alerted", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [makeRun(50, "success", "2026-10-13T11:00:00Z")];

    const result = evaluate({ runs, jobsByRun: {}, now, priorState: PRIOR_STATE_FRESH });

    expect(result.shouldRecover).toBe(false);
    expect(result.message).toBeNull();
  });

  it("re-alerts for a NEW streak after recovery", () => {
    // After recovery the state is reset; a new streak > 24h should alert.
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [
      makeRun(60, "failure", "2026-10-13T10:00:00Z"),
      makeRun(59, "failure", "2026-10-12T09:00:00Z"), // streak start > 25h ago
      makeRun(58, "success", "2026-10-12T07:00:00Z"),
    ];
    const priorReset = { alerted: false, streakStartRunId: null };

    const result = evaluate({ runs, jobsByRun: {}, now, priorState: priorReset });

    expect(result.shouldAlert).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

describe("evaluate — edge cases", () => {
  it("returns status=unknown when runs array is empty", () => {
    const result = evaluate({ runs: [], jobsByRun: {}, now: Date.now(), priorState: PRIOR_STATE_FRESH });
    expect(result.status).toBe("unknown");
    expect(result.shouldAlert).toBe(false);
  });

  it("skips in-progress runs (conclusion=null)", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [
      makeRun(70, null,      "2026-10-13T11:30:00Z"), // in progress
      makeRun(69, "failure", "2026-10-10T08:00:00Z"), // >72h ago
    ];
    // Only run 69 is completed; streak=1 run, streakStart=run69 (>24h)
    const result = evaluate({ runs, jobsByRun: {}, now, priorState: PRIOR_STATE_FRESH });
    expect(result.shouldAlert).toBe(true);
    expect(result.durationHours).toBeGreaterThan(24);
  });

  it("falls back to step names when top-level job passes but a step fails", () => {
    const now = new Date("2026-10-13T12:00:00Z").getTime();
    const runs = [
      makeRun(80, "failure", "2026-10-12T10:00:00Z"), // >26h ago
    ];
    const jobs = {
      80: [{ id: 200, name: "lint + test + build + audit", conclusion: "success",
             steps: [{ name: "Vitest", conclusion: "failure" }] }],
    };
    const result = evaluate({ runs, jobsByRun: jobs, now, priorState: PRIOR_STATE_FRESH });
    expect(result.shouldAlert).toBe(true);
    expect(result.message).toContain("Vitest");
  });
});
