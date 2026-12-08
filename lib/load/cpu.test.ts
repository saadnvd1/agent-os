import { describe, expect, it } from "vitest";
import { busyBetween } from "./cpu";

describe("cpu busy share", () => {
  it("is the busy part of the time between two readings", () => {
    expect(
      busyBetween({ busy: 100, total: 1000 }, { busy: 180, total: 1100 })
    ).toBe(0.8);
  });

  it("is unknown when no time passed", () => {
    expect(
      busyBetween({ busy: 1, total: 10 }, { busy: 1, total: 10 })
    ).toBeNull();
  });
});
