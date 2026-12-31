import { describe, expect, it, vi } from "vitest";
import { lsofCwds } from "./list";
import { pickProcesses } from "./pick";
import { sweepStrayProcesses } from "./sweep";
import { stopWorktreeProcesses } from "./stop";
import type { Proc } from "./types";

const WT = "/home/u/.agent-os/worktrees/rails-ab12";
const p = (pid: number, o: Partial<Proc> = {}): Proc => ({
  pid,
  ppid: 1,
  pgid: pid,
  cwd: "/",
  command: "sleep 1",
  ...o,
});

const procs: Proc[] = [
  p(10, { command: "node server.js", cwd: "/home/u/agentos" }), // the server
  p(11, { ppid: 10, command: "tmux -S /x new-session", cwd: WT }),
  p(100, { command: "foreman start", cwd: WT, pgid: 100 }),
  p(101, { ppid: 100, pgid: 100, command: "puma", cwd: `${WT}/app` }),
  p(102, { ppid: 100, pgid: 100, command: "vite", cwd: "/" }),
  p(103, { command: `node ${WT}/bin/vite.js`, cwd: "/" }),
  p(104, { command: "ruby", cwd: `${WT}-other` }),
  p(105, { command: "ruby", cwd: "/home/u/other-project" }),
  p(106, { command: "ruby", cwd: `${WT} (deleted)` }),
  p(107, { command: `cat ${WT}-other/file`, cwd: "/" }),
  p(108, { command: "node", cwd: "/" }),
];

const ids = (picked: { pid: number }[]) => picked.map((x) => x.pid).sort();

describe("picking a worktree's processes", () => {
  it("takes what runs inside it or names it, nothing outside", () => {
    const got = pickProcesses({ procs, worktree: WT, serverPids: [10] });
    expect(ids(got)).toEqual([100, 101, 103, 106]);
  });

  it("takes the holder of a port the task was given", () => {
    const got = pickProcesses({
      procs,
      worktree: WT,
      portHolders: [108, 105],
      serverPids: [10],
    });
    expect(ids(got)).toEqual([100, 101, 103, 105, 106, 108]);
  });

  it("never takes the server, its ancestors or a tmux, even in the worktree", () => {
    const all = procs.map((x) => ({ ...x, cwd: WT }));
    const chain = [
      p(1, { cwd: WT }),
      p(5, { ppid: 1, cwd: WT }),
      ...all.map((x) => (x.pid === 10 ? { ...x, ppid: 5 } : x)),
    ];
    const got = pickProcesses({
      procs: chain,
      worktree: WT,
      portHolders: [10, 5],
      serverPids: [10],
    });
    expect(ids(got)).not.toContain(10);
    expect(ids(got)).not.toContain(5);
    expect(ids(got)).not.toContain(1);
    expect(ids(got)).not.toContain(11);
  });

  it("signals the group only when it holds no server or tmux", () => {
    const shared = [
      p(10, { pgid: 50 }),
      p(60, { pgid: 50, cwd: WT, command: "puma" }),
      p(70, { pgid: 70, cwd: WT, command: "vite" }),
    ];
    const got = pickProcesses({
      procs: shared,
      worktree: WT,
      serverPids: [10],
    });
    expect(got.find((x) => x.pid === 60)?.group).toBe(false);
    expect(got.find((x) => x.pid === 70)?.group).toBe(true);
  });
});

describe("stopping them", () => {
  it("sends TERM to the group, then KILL to what survives", async () => {
    const kill = vi.fn();
    let alive = true;
    const stopped = await stopWorktreeProcesses(WT, [3000], {
      list: async () => [procs[0], procs[2], procs[3]],
      holders: async () => [],
      serverPids: () => [10],
      kill,
      alive: () => alive,
      sleep: async () => {
        alive = true;
      },
      graceMs: 0,
    });
    expect(kill).toHaveBeenNthCalledWith(1, -100, "SIGTERM");
    expect(kill).toHaveBeenCalledWith(-100, "SIGKILL");
    expect(stopped.map((s) => s.pid)).toEqual([100, 101]);
  });

  it("does not wait or kill when nothing matches", async () => {
    const kill = vi.fn();
    const out = await stopWorktreeProcesses("/elsewhere", [], {
      list: async () => procs,
      serverPids: () => [10],
      kill,
    });
    expect(out).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });
});

describe("the sweep", () => {
  const root = "/home/u/.agent-os/worktrees";
  it("stops processes of a worktree that is gone, leaves live ones", async () => {
    const kill = vi.fn();
    const list = [
      p(10, { cwd: "/home/u/agentos" }),
      p(200, { cwd: `${root}/dead-1/app`, command: "puma", pgid: 200 }),
      p(201, { cwd: "/", command: `node ${root}/dead-1/x.js`, pgid: 201 }),
      p(300, { cwd: `${root}/live-1`, command: "puma", pgid: 300 }),
      p(400, { cwd: "/home/u/proj", command: "puma" }),
    ];
    const stopped = await sweepStrayProcesses(
      {
        list: async () => list,
        serverPids: () => [10],
        kill,
        alive: () => false,
        graceMs: 0,
      },
      root,
      (w) => w.endsWith("live-1")
    );
    expect(stopped.map((s) => s.pid).sort()).toEqual([200, 201]);
    expect(kill).toHaveBeenCalledWith(-200, "SIGTERM");
    expect(kill).not.toHaveBeenCalledWith(-300, expect.anything());
    expect(kill).not.toHaveBeenCalledWith(-10, expect.anything());
  });
});

describe("the sweep leaves live work alone", () => {
  const root = "/home/u/.agent-os/worktrees";
  const live = `${root}/app-live`;
  const sweep = async (list: Proc[], why: string | null = null) => {
    const kill = vi.fn();
    const stopped = await sweepStrayProcesses(
      {
        list: async () => list,
        cwdProblem: () => why,
        serverPids: () => [10],
        kill,
        alive: () => false,
        graceMs: 0,
      },
      root,
      (w) => w === live
    );
    return { kill, stopped: stopped.map((s) => s.pid) };
  };

  it.each([
    `bash -c cd ${live}; npm test`,
    `bash -c cd ${live}&& npm test`,
    `bash -c cd ${live}|cat`,
    `bash -c (cd ${live}) >log`,
    `bash -c cd "${live}"; x=\`ls ${live}\``,
    `bash -c cd '${live}',${live}<in`,
    `bash -c ls ${root}/app-* ${root}/app-$X ${root}/app-{a,b}`,
    `bash -c ls ${root}/app-li?e ${root}/app-[l]ive`,
  ])("leaves %s", async (command) => {
    for (const cwd of ["/", live, null]) {
      const { stopped } = await sweep([p(1), p(300, { command, cwd })]);
      expect(stopped).toEqual([]);
    }
  });

  it.each([";", "&&", "|", ")", '"', "'", "`", ">", ",", ""])(
    "still sweeps a removed worktree named before %j",
    async (end) => {
      const command = `bash -c cd ${root}/app-dead${end} npm test`;
      const { stopped } = await sweep([p(300, { command })]);
      expect(stopped).toEqual([300]);
    }
  );

  const session = [
    p(20, { command: "tmux new-session" }),
    p(21, { ppid: 20, command: "claude", cwd: "/home/u/repo" }),
  ];

  it.each([
    `bash -c git worktree remove ${root}/app-dead && npm run long`,
    `bash -c until test -f ${root}/app-dead/done; do sleep 1; done`,
    `bash -c git worktree add ${root}/app-new`,
  ])("leaves a live session's %s", async (command) => {
    const shell = p(300, { ppid: 21, command, cwd: "/home/u/repo" });
    const { kill } = await sweep([...session, shell]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("leaves a text match whose parent can't be seen", async () => {
    const command = `node ${root}/app-dead/x.js`;
    const { stopped } = await sweep([p(1), p(300, { command, ppid: 999 })]);
    expect(stopped).toEqual([]);
  });

  it("stops an orphan and its child, under init or a user's systemd", async () => {
    const command = `node ${root}/app-dead/x.js`;
    for (const ppid of [1, 40]) {
      const { stopped } = await sweep([
        p(40, { command: "/usr/lib/systemd/systemd --user" }),
        p(300, { command, ppid }),
        p(301, { command, ppid: 300, pgid: 300 }),
      ]);
      expect(stopped).toEqual([300, 301]);
    }
  });

  it("spares the group an orphan shares with a live process", async () => {
    const { kill } = await sweep([
      ...session,
      p(300, { command: `node ${root}/app-dead/x.js`, pgid: 310 }),
      p(310, { ppid: 21, command: "npm run long", pgid: 310 }),
    ]);
    expect(kill.mock.calls).toEqual([[300, "SIGTERM"]]);
  });

  it("never goes by the command of a process with no readable folder", async () => {
    const command = `node ${root}/app-dead/x.js`;
    const { stopped } = await sweep([p(1), p(300, { command, cwd: null })]);
    expect(stopped).toEqual([]);
  });

  it("stops nothing without folders, and says why once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const list = [
      p(300, { command: `bash -c cd ${root}/app-dead; x`, cwd: null }),
    ];
    for (let i = 0; i < 3; i++) {
      const { kill } = await sweep(list, "lsof isn't installed");
      expect(kill).not.toHaveBeenCalled();
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("lsof isn't installed");
    warn.mockRestore();
  });

  it("removing a worktree spares its namesakes and other worktrees", () => {
    const foo = `${root}/app-foo`;
    const bar = `${root}/app-foo-bar`;
    const got = pickProcesses({
      worktree: foo,
      serverPids: [10],
      procs: [
        p(1, { command: `vite ${bar}/x`, cwd: bar }),
        p(2, { command: `node ${bar}/s.js --ref ${foo}` }),
        p(3, { command: `tail -f ${foo}/log`, cwd: `${root}/app-other` }),
        p(4, { command: `cd ${bar}; ls` }),
        p(5, { command: `node ${foo}/x.js`, cwd: null }),
        p(6, { command: `bash -c cd ${foo}; vite` }),
      ],
    });
    expect(ids(got)).toEqual([6]);
  });
});

describe("reading folders", () => {
  const fails = (e: object) => async () => {
    throw Object.assign(new Error("x"), e);
  };
  const out = "p12\nn/a/b\n";

  it("uses what lsof printed before exiting non-zero", async () => {
    const got = await lsofCwds(fails({ code: 1, stdout: out }));
    expect(got).toEqual({ cwds: new Map([[12, "/a/b"]]), problem: null });
  });

  it.each([
    [fails({ code: "ENOENT" }), "isn't installed"],
    [fails({ killed: true, stdout: out }), "timed out"],
    [fails({ code: 1, stdout: "" }), "failed"],
    [async () => ({ stdout: "" }), "no folders"],
  ])("reports why there are none", async (exec, why) => {
    const got = await lsofCwds(exec);
    expect(got.cwds.size).toBe(0);
    expect(got.problem).toContain(why);
  });
});
