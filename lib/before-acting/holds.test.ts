import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  db,
  merges,
  mergeArmed,
  armTask,
  runTool,
} from "@/lib/orchestrator/armed.test-helpers";
import { gated } from "./before-acting.test-helpers";
import { forgetAnswers } from "./askProject";

const { queueIfNeeded, startQueuedNow } = await import("@/lib/tasks/queue");
const { tickQueue } = await import("@/lib/tasks/queue-tick");
const { createSchedule, runNow } = await import("@/lib/schedules");
const { runSlot } = await import("@/lib/schedules/run");
const { realDeps } = await import("@/lib/schedules/start");
const { judge, mergeJudged } = await import("@/lib/orchestrator/signoff");

vi.mock("@/lib/tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tasks")>()),
  createTask: async () => {
    throw new Error("a held task must not start");
  },
}));

const sessionOf = (id: string) =>
  db.prepare(`SELECT * FROM session_rows WHERE id = ?`).get(id) as never;
const count = (sql: string, ...args: unknown[]) =>
  (db.prepare(sql).get(...args) as { n: number }).n;

beforeEach(forgetAnswers);

describe("a held project", () => {
  it("keeps an armed task armed, uncounted, and merges it once on yes", async () => {
    const t = gated();
    t.say("the other one leads");
    armTask(sessionOf(t.task));
    const judged = vi.fn(judge);
    const deps = { judge: judged, merge: mergeJudged, review: vi.fn() };
    await mergeArmed(t.w, t.facts(), deps);
    await mergeArmed(t.w, t.facts(), deps);
    expect(judged).not.toHaveBeenCalled();
    expect(merges).toEqual([]);
    expect(
      count(
        `SELECT COUNT(*) AS n FROM orchestrator_events WHERE key LIKE 'armed:%'`
      )
    ).toBe(0);
    t.say("");
    forgetAnswers();
    await mergeArmed(t.w, t.facts(), {
      ...deps,
      judge: vi.fn(async () => ({
        ok: true as const,
        sha: t.sha,
        pr: 7,
      })) as never,
    });
    expect(merges).toHaveLength(1);
  });

  it("refuses the merge right before gh when the answer turned to no", async () => {
    const t = gated();
    const verdict = { ok: true as const, sha: t.sha, pr: 7 };
    t.say("no longer");
    await expect(
      mergeJudged(t.w, sessionOf(t.task), verdict as never)
    ).rejects.toThrow(/Held/);
    expect(merges).toEqual([]);
  });

  it("refuses sign_off, direct too, before judging", async () => {
    const t = gated();
    t.say("not now");
    await expect(runTool(t.w, "sign_off", { task: "add-a" })).rejects.toThrow(
      /Held.*not now/
    );
    expect(merges).toEqual([]);
    expect(
      count(
        `SELECT COUNT(*) AS n FROM orchestrator_checks WHERE session_id = ? AND kind = 'review'`,
        t.task
      )
    ).toBe(0);
  });

  it("leaves queued work in line, and Start now needs a go ahead", async () => {
    const t = gated();
    t.say("not now");
    const queued = queueIfNeeded(
      { projectId: t.projectId, prompt: "later", startedVia: "person" },
      true
    )!;
    await tickQueue();
    const row = db
      .prepare(
        `SELECT status, wait_code, attempts FROM task_queue WHERE id = ?`
      )
      .get(queued.id);
    expect(row).toEqual({
      status: "queued",
      wait_code: "project",
      attempts: 0,
    });
    await expect(startQueuedNow(queued.id)).rejects.toThrow(/Held/);
  });

  it("skips a recurring run, keeps a one-off, and lets Run now go ahead", async () => {
    const t = gated();
    t.say("not now");
    const recurring = createSchedule({
      workspaceId: t.w,
      projectId: t.projectId,
      name: "nightly",
      cron: "0 3 * * *",
      prompt: "do it",
      kind: "task",
    });
    const start = vi.fn(async () => "s1");
    const deps = { ...realDeps, start, notify: vi.fn() };
    const skipped = await runSlot(recurring, Date.now(), "schedule", deps);
    expect(skipped).toMatchObject({ outcome: "skipped" });
    expect(skipped?.detail).toMatch(/^held: .*not now/);
    await expect(runNow(recurring.id, deps)).rejects.toThrow(/Held/);
    expect(start).not.toHaveBeenCalled();
    const ran = await runNow(recurring.id, deps, true);
    expect(ran.outcome).toBe("started");
  });

  it("runs a held one-off once the project says yes", async () => {
    const t = gated();
    t.say("not now");
    const once = createSchedule({
      workspaceId: t.w,
      projectId: t.projectId,
      name: "once",
      at: new Date(Date.now() + 60_000).toISOString(),
      prompt: "do it",
      kind: "task",
    });
    const start = vi.fn(async () => "s1");
    const deps = { ...realDeps, start, notify: vi.fn() };
    const due = once.run_at!;
    for (let tick = 0; tick < 2; tick++)
      expect(await runSlot(once, due, "schedule", deps)).toMatchObject({
        outcome: "skipped",
      });
    t.say("");
    forgetAnswers();
    expect(await runSlot(once, due, "schedule", deps)).toMatchObject({
      outcome: "started",
    });
    expect(start).toHaveBeenCalledTimes(1);
  });
});
