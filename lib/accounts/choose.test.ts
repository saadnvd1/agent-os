import fs from "fs";
import os from "os";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  choose,
  hasRoomElsewhere,
  pickAccount,
  type Candidate,
} from "./choose";
import { clearRefusals, recordRefusal } from "./refusals";
import { setSpillEnabled } from "./spill";
import { seenWindows, standingFrom, standingOf } from "./standing";
import { updateAccount } from "./store";
import { reading, resetAccounts, secondAccount } from "./testing";

const HOUR = 3_600_000;
const account = (
  id: string,
  pct: number,
  over: Partial<Candidate> & { perHour?: number; fullUntil?: number } = {}
): Candidate => ({
  id,
  enabled: true,
  spill: true,
  standing: {
    pct,
    fullUntil: over.fullUntil ?? (pct >= 100 ? 1000 : null),
    unusedPerHour: over.perHour ?? 100 - pct,
    resetsAt: null,
  },
  ...over,
});
const pick = (
  candidates: Candidate[],
  input: { current?: string; home?: string; spill?: boolean } = {}
) =>
  choose({
    candidates,
    home: input.home ?? "main",
    current: input.current ?? null,
    spill: input.spill ?? true,
    nearPct: 95,
  });

describe("choose", () => {
  it("takes home while it has room, whatever the others have", () => {
    expect(pick([account("main", 90), account("b", 0)]).accountId).toBe("main");
  });

  it("spills both ways once home is near", () => {
    const list = [account("main", 96), account("b", 10)];
    expect(pick(list).accountId).toBe("b");
    expect(
      pick([account("main", 10), account("b", 96)], { home: "b" }).accountId
    ).toBe("main");
  });

  it("picks the most unused share per hour until its reset", () => {
    const list = [
      account("main", 99),
      account("slow", 10, { perHour: 1 }),
      account("soon", 60, { perHour: 20 }),
    ];
    expect(pick(list).accountId).toBe("soon");
  });

  it("stays on the account it moved to, though home has room again", () => {
    const list = [account("main", 10), account("b", 50)];
    expect(pick(list, { current: "b" }).accountId).toBe("b");
    expect(
      pick([account("main", 10), account("b", 97)], { current: "b" }).accountId
    ).toBe("main");
  });

  it("moves between no two near accounts", () => {
    const list = [account("main", 96), account("b", 97)];
    expect(pick(list, { current: "b" }).accountId).toBe("b");
    expect(pick(list).accountId).toBe("main");
  });

  it("holds when nothing has room, until the earliest reset", () => {
    const list = [
      account("main", 100, { fullUntil: 9000 }),
      account("b", 100, { fullUntil: 5000 }),
    ];
    expect(pick(list).full).toEqual({ until: 5000 });
  });

  it("keeps to home with either switch off", () => {
    const list = [account("main", 100, { fullUntil: 7 }), account("b", 0)];
    expect(pick(list, { spill: false })).toEqual({
      accountId: "main",
      full: { until: 7 },
    });
    expect(
      pick([list[0], account("b", 0, { spill: false })]).full
    ).toBeDefined();
    expect(pick([{ ...list[0], spill: false }, list[1]]).full).toBeDefined();
  });
});

describe("standing", () => {
  beforeEach(resetAccounts);

  it("judges every window, and counts one past its reset as empty", () => {
    const now = Date.now();
    const s = standingFrom(
      [
        { window: "five_hour", pct: 100, resetsAt: now - 1, sampledAt: now },
        {
          window: "seven_day",
          pct: 40,
          resetsAt: now + 30 * HOUR,
          sampledAt: now,
        },
      ],
      null,
      now
    );
    expect(s).toMatchObject({ pct: 40, fullUntil: null, unusedPerHour: 2 });
  });

  it("is full until the latest of its full windows resets", () => {
    reading("main", 100, { window: "five_hour", hours: 2 });
    reading("main", 100, { hours: 50 });
    const { fullUntil } = standingOf("main", null);
    expect(fullUntil! - Date.now()).toBeGreaterThan(49 * HOUR);
  });

  it("never calls a window full from the event's status", async () => {
    const { parseRateLimit, recordReadings } =
      await import("../usage/rate-limits");
    recordReadings(
      parseRateLimit({
        status: "rejected",
        unifiedWindows: {
          seven_day: { utilization: 0.07, resetsAt: Date.now() / 1000 + 3600 },
        },
      }),
      "event"
    );
    expect(standingOf("main", null)).toMatchObject({
      pct: expect.closeTo(7),
      fullUntil: null,
    });
  });

  it("ignores the statusline's file once there's a second account", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aos-limits-"));
    const file = path.join(dir, "limits.json");
    const sec = Math.floor(Date.now() / 1000);
    fs.writeFileSync(
      file,
      JSON.stringify({ window: sec + 3600, samples: [[sec, 99]] })
    );
    try {
      expect(seenWindows("main", { file })).toMatchObject([{ pct: 99 }]);
      secondAccount();
      expect(seenWindows("main", { file })).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("holds a per-model refusal against that family only", () => {
    recordRefusal("main", "opus", Date.now() + HOUR);
    expect(standingOf("main", "opus").fullUntil).not.toBeNull();
    expect(standingOf("main", "sonnet").fullUntil).toBeNull();
  });

  it("forgets a refusal only on later evidence", () => {
    const at = Date.now() - 5 * 60_000;
    recordRefusal("main", "all", Date.now() + HOUR, at);
    clearRefusals("main", "all", at + 1000);
    expect(standingOf("main", null).fullUntil).not.toBeNull();
    clearRefusals("main", "all");
    expect(standingOf("main", null).fullUntil).toBeNull();
  });
});

describe("pickAccount", () => {
  beforeEach(resetAccounts);

  it("reads the switches and the move-at setting", () => {
    const b = secondAccount();
    reading("main", 96);
    reading(b.id, 5);
    expect(pickAccount("main", null, null).accountId).toBe(b.id);
    expect(hasRoomElsewhere("main")).toBe(true);
    updateAccount(b.id, { spill: false });
    expect(pickAccount("main", null, null).accountId).toBe("main");
    expect(hasRoomElsewhere("main")).toBe(false);
    updateAccount(b.id, { spill: true });
    setSpillEnabled(false);
    expect(pickAccount("main", null, null).accountId).toBe("main");
  });
});
