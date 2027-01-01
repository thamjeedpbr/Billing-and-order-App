/**
 * docs/40 §5 — this PC becomes a counter of the shop PC (Super admin asked for it, and the person here said yes). The order
 * keeps every bill: the shop PC must answer first, then nothing more is saved here, the rest goes up, Quikpair is told,
 * and only then does this PC change over. Any failure leaves the PC working as before. Without Electron, so it can be
 * tested (tests/desktop-counter.test.ts).
 */
export type Step = { ok: boolean; more?: boolean; busy?: boolean; error?: string } | null;
export type CounterDeps<H> = {
  /** the shop PC on this Wi-Fi, by its bill series (S1) — null when it doesn't answer */
  findHub: () => Promise<H | null>;
  /** a PC with a copy of its own (setup C); null on setup D, where every bill is in the cloud database already */
  copy: null | {
    close: (closed: boolean) => Promise<{ ok: boolean; error?: string }>;
    sync: () => Promise<Step>;
    pending: () => Promise<boolean>;
  };
  report: () => Promise<{ ok: boolean; error?: string }>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
};
const LIMIT_MS = 15 * 60_000;

export async function becomeCounter<H>(d: CounterDeps<H>): Promise<{ ok: true; hub: H } | { ok: false; error: string }> {
  const wait = d.wait ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))), now = d.now ?? Date.now;
  const missing = "The shop PC does not answer on this Wi-Fi. Open the app on it, check that both PCs are on the same Wi-Fi and that This PC › Share on shop Wi-Fi is on there, then try again.";
  if (!(await d.findHub())) return { ok: false, error: missing };
  const fail = async (error: string) => { await d.copy?.close(false).catch(() => {}); return { ok: false as const, error }; };
  try {
    if (d.copy) {
      const c = await d.copy.close(true);
      if (!c.ok) return await fail(c.error ?? "This PC could not stop taking bills. Try again.");
      const until = now() + LIMIT_MS;
      for (;;) {
        const r = await d.copy.sync();
        if (r && !r.ok) return await fail(`This PC could not send its last bills: ${r.error ?? "no answer"}`);
        // a run that says it is finished also told the website that nothing waits here
        if (r && !r.busy && !r.more && !(await d.copy.pending())) break;
        if (now() > until) return await fail("This PC still has bills to send. Leave it open with the internet on, then try again.");
        if (!r || r.busy) await wait(1_000);
      }
    }
    const hub = await d.findHub(); // sending can take a while: it must still be there
    if (!hub) return await fail(missing);
    const said = await d.report();
    if (!said.ok) return await fail(said.error ?? "Quikpair did not answer. Check the internet, then try again.");
    return { ok: true, hub };
  } catch (e) { return await fail(e instanceof Error ? e.message : String(e)); }
}
