import { describe, expect, it } from "vitest";
import { lsofBin } from "./lsof";

const only = (file: string) => (p: string) => p === file;

describe("finding lsof", () => {
  it("uses the plain name when PATH has it", () => {
    expect(lsofBin("/x:/usr/bin", only("/usr/bin/lsof"))).toBe("lsof");
  });

  it("finds it in /usr/sbin when PATH leaves that out", () => {
    expect(lsofBin("/usr/bin:/bin", only("/usr/sbin/lsof"))).toBe(
      "/usr/sbin/lsof"
    );
  });

  it("falls back to the plain name when it isn't installed", () => {
    expect(lsofBin("/usr/bin", () => false)).toBe("lsof");
  });
});
