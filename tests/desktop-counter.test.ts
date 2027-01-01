import { describe, expect, it } from "vitest";
import { becomeCounter, type CounterDeps, type Step } from "../desktop/src/counter-core";

/** docs/40 §5: a PC becomes a counter only when nothing it made can be left behind. */
const HUB = { name: "Shop PC" };
function pc(o: { hub?: (typeof HUB | null)[]; runs?: Step[]; pending?: boolean[]; close?: boolean; report?: boolean; copy?: boolean } = {}) {
  const log: string[] = [];
  let clock = 0;
  const next = <T,>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
  const hub = o.hub ?? [HUB], runs = o.runs ?? [{ ok: true }], pending = o.pending ?? [false];
  const d: CounterDeps<typeof HUB> = {
    findHub: async () => { log.push("find"); return next(hub); },
    copy: o.copy === false ? null : {
      close: async (c) => { log.push(c ? "close" : "open"); return o.close === false && c ? { ok: false, error: "busy" } : { ok: true }; },
      sync: async () => { log.push("sync"); clock += 60_000; return next(runs); },
      pending: async () => next(pending),
    },
    report: async () => { log.push("report"); return o.report === false ? { ok: false, error: "no" } : { ok: true }; },
    wait: async () => { clock += 1000; }, now: () => clock,
  };
  return { log, run: () => becomeCounter(d) };
}

describe("a PC becomes a counter (docs/40 §5)", () => {
  it("shop PC first, then close, send, look again, tell us", async () => {
    const p = pc({ runs: [null, { ok: true, busy: true }, { ok: true, more: true }, { ok: true }], pending: [true, false] });
    expect(await p.run()).toEqual({ ok: true, hub: HUB });
    expect(p.log).toEqual(["find", "close", "sync", "sync", "sync", "sync", "sync", "find", "report"]);
  });
  it("setup D has nothing to send", async () => {
    const p = pc({ copy: false });
    expect((await p.run()).ok).toBe(true);
    expect(p.log).toEqual(["find", "find", "report"]);
  });
  it("no shop PC: nothing is touched", async () => {
    const p = pc({ hub: [null] });
    expect((await p.run()).ok).toBe(false);
    expect(p.log).toEqual(["find"]);
  });
  it.each([
    ["a save that does not end", { close: false }],
    ["a refused upload", { runs: [{ ok: false, error: "x" }] }],
    ["bills that never go", { pending: [true] }],
    ["the shop PC gone meanwhile", { hub: [HUB, null] }],
    ["no answer from us", { report: false }],
  ])("opens again after %s", async (_, o) => {
    const p = pc(o as Parameters<typeof pc>[0]);
    expect((await p.run()).ok).toBe(false);
    expect(p.log.at(-1)).toBe("open");
  });
});
