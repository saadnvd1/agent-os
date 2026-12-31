import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  readUsage,
  unknownText,
  windowRefusal,
  type Series,
  type UsageState,
} from "./usage";
import type { LimitWindow } from "@/lib/usage/rate-limits";
import { tempDir } from "@/lib/test-temp";

const now = 1_800_000_000;
const none = () => null;
const series = (window: number, ...samples: [number, number][]): Series => ({
  window,
  samples,
});

function limitsFile(...samples: [number, number][]) {
  const dir = tempDir("aos-limits-");
  const file = path.join(dir, "limits.json");
  fs.writeFileSync(file, JSON.stringify({ window: now + 3600, samples }));
  return file;
}
const missing = path.join(os.tmpdir(), "aos-no-such-limits.json");
const time = (sec: number) =>
  new Date(sec * 1000).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

// The store's samples for the 5-hour window, and the weekly one when given.
const store =
  (five: Series | null, seven: Series | null = null) =>
  (window: LimitWindow) =>
    window === "five_hour" ? five : seven;
const read = (
  stored: (window: LimitWindow) => Series | null,
  file = missing,
  activity: () => number | null = none
) => readUsage({ file, nowSec: now, stored, activity });
const five = (state: UsageState) => state.windows[0];

describe("readUsage merges AgentOS's readings with the statusline's file", () => {
  it("uses AgentOS's own readings when the file is missing", () => {
    expect(read(store(series(now + 3600, [now - 30, 33])))).toEqual({
      windows: [
        {
          window: "five_hour",
          live: { pct: 33, resetsIn: 3600, burnPerMin: null, capsIn: null },
        },
      ],
    });
  });

  it("uses the file when it was sampled after the store", () => {
    const u = read(
      store(series(now + 7200, [now - 400, 10])),
      limitsFile([now - 20, 50])
    );
    expect(five(u)).toMatchObject({ live: { pct: 50, resetsIn: 3600 } });
  });

  it("uses the store when it is newer than the file", () => {
    const u = read(
      store(series(now + 7200, [now - 10, 12])),
      limitsFile([now - 500, 50])
    );
    expect(five(u)).toMatchObject({ live: { pct: 12, resetsIn: 7200 } });
  });

  it("takes the burn rate from one source's samples, not both", () => {
    const u = read(
      store(series(now + 10_800, [now - 30, 2])),
      limitsFile([now - 1230, 40], [now - 60, 60])
    );
    // The store is newer, but its one sample gives no rate.
    expect(five(u)).toMatchObject({ live: { pct: 2, burnPerMin: null } });
    const burning = read(
      store(series(now + 10_800, [now - 1230, 40], [now - 30, 60]))
    );
    expect(five(burning)).toMatchObject({
      live: { pct: 60, burnPerMin: 1, capsIn: 2400 },
    });
  });

  it("is main's only: another account never reads the file", () => {
    const u = readUsage({
      account: "second",
      file: limitsFile([now - 5, 90]),
      nowSec: now,
      stored: () => null,
      activity: none,
    });
    expect(u.windows).toEqual([]);
  });
});

describe("the windows an account reports", () => {
  const week = now + 5 * 86_400;

  it("leaves out one missing from the newest events", () => {
    const u = read(
      store(
        series(now - 86_000, [now - 90_000, 99]),
        series(week, [now - 30, 40])
      )
    );
    expect(u.windows.map((w) => w.window)).toEqual(["seven_day"]);
    expect(windowRefusal(u, now)).toBeNull();
  });

  it("isn't hidden by a newer statusline sample", () => {
    const u = read(
      store(null, series(week, [now - 3000, 100])),
      limitsFile([now - 5, 9])
    );
    expect(u.windows.map((w) => w.window)).toEqual(["five_hour", "seven_day"]);
    expect(windowRefusal(u, now)).toMatch(/weekly window was 100% used/);
  });

  it("refuses on a full weekly window, and names it", () => {
    const u = read(
      store(series(now + 3600, [now - 30, 5]), series(week, [now - 30, 100]))
    );
    expect(windowRefusal(u, now)).toMatch(
      /^the weekly usage window is used up; it resets in /
    );
  });

  it("projects the weekly one only over hours, once it's nearly full", () => {
    const weekly = (...samples: [number, number][]) =>
      read(store(null, series(week, ...samples)));
    // A burst over 20 minutes says nothing about days.
    expect(
      windowRefusal(weekly([now - 1230, 80], [now - 30, 90]), now)
    ).toBeNull();
    // The same pace over 8 hours does, but not from a low level.
    expect(
      windowRefusal(weekly([now - 8 * 3600, 30], [now - 30, 40]), now)
    ).toBeNull();
    expect(
      windowRefusal(weekly([now - 8 * 3600, 80], [now - 30, 90]), now)
    ).toMatch(/weekly usage window is 90% used and at this rate runs out/);
  });

  it("doesn't lock on a high weekly figure that has gone stale", () => {
    const u = read(store(null, series(week, [now - 7200, 95])));
    expect(windowRefusal(u, now)).toBeNull();
  });
});

describe("staleness", () => {
  it("gives no figure, but not unknown, at 11 minutes", () => {
    expect(read(store(series(now + 3600, [now - 660, 20])))).toEqual({
      windows: [{ window: "five_hour", live: null }],
    });
  });

  it("is unknown past 15 minutes, with the last value seen", () => {
    const sampled = now - 3700;
    const u = read(store(series(now + 3600, [sampled, 61.7])));
    expect(u).toEqual({
      windows: [
        {
          window: "five_hour",
          unknown: `No agent has run since ${time(sampled)}, so usage isn't sampled`,
          last: { pct: 61, resetsAt: now + 3600, sampledAt: sampled },
        },
      ],
    });
  });

  it("says so, but refuses nothing, when nothing was ever sampled", () => {
    const u = read(store(null));
    expect(u).toEqual({
      windows: [],
      unknown:
        "No agent has reported the usage window yet, so usage isn't sampled",
    });
    expect(windowRefusal(u, now)).toBeNull();
  });

  it("survives a store that throws", () => {
    const boom = () => {
      throw new Error("no db");
    };
    const u = read(boom, limitsFile([now - 5, 9]), boom);
    expect(five(u)).toMatchObject({ live: { pct: 9 } });
  });
});

describe("the unknown text", () => {
  it("says no agent has run when nothing ran after the sample", () => {
    expect(unknownText(now - 7200, (now - 7300) * 1000, now)).toBe(
      `No agent has run since ${time(now - 7200)}, so usage isn't sampled`
    );
    expect(unknownText(now - 7200, null, now)).toMatch(
      /^No agent has run since/
    );
  });

  it("adds the date when the sample is from another day", () => {
    const old = now - 3 * 86400;
    expect(unknownText(old, null, now)).toMatch(
      /^No agent has run since [A-Z][a-z]{2} \d+, .*(AM|PM), so usage isn't sampled$/
    );
  });

  it("says agents ran without reporting, when they did", () => {
    expect(unknownText(now - 7200, (now - 600) * 1000, now)).toBe(
      `Agents ran at ${time(now - 600)} but didn't report the usage window; it was last sampled at ${time(now - 7200)}`
    );
  });
});

describe("windowRefusal on an unknown window", () => {
  const unknown = (pct: number, resetsAt: number | null): UsageState => ({
    windows: [
      {
        window: "five_hour",
        unknown: "No agent has run since 7:58 PM, so usage isn't sampled",
        last: { pct, resetsAt, sampledAt: now - 7200 },
      },
    ],
  });

  it("allows a low last value, and one whose window has reset", () => {
    expect(windowRefusal(unknown(40, now + 600), now)).toBeNull();
    expect(windowRefusal(unknown(99, now - 1), now)).toBeNull();
  });

  it("refuses a last value near the cap while its window is open", () => {
    expect(windowRefusal(unknown(92, now + 600), now)).toMatch(
      /^No agent has run since 7:58 PM.*; the 5-hour window was 92% used when last seen and resets at /
    );
  });
});
