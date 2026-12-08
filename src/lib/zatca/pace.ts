/**
 * Pacing ZATCA sends in one run (the background job batch, "Send all" for a device). Fatoora answers a burst of calls
 * on one device certificate (or one IP) with HTTP 429 "Too many requests": so bills go out one at a time with a short
 * pause between them, and after a 429 the rest of the run waits for the next run instead of hammering ZATCA.
 * One pacer per run — never kept at module scope.
 */
export const ZATCA_SEND_GAP_MS = 1000;

/** Thrown by the `zatca_submit` job when ZATCA said 429: the runner stops sending ZATCA jobs for the rest of the run. */
export class ZatcaRateLimited extends Error {
  constructor(message: string) { super(message); this.name = "ZatcaRateLimited"; }
}

export const isZatcaRateLimited = (e: unknown) => e instanceof ZatcaRateLimited || (e instanceof Error && e.name === "ZatcaRateLimited");

export class ZatcaPacer {
  private sent = false;
  private stopped = false;
  constructor(private gapMs = ZATCA_SEND_GAP_MS, private wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {}

  /** Call before each send: false = ZATCA said 429 earlier in this run, leave this bill for the next run. */
  async next(): Promise<boolean> {
    if (this.stopped) return false;
    if (this.sent && this.gapMs > 0) await this.wait(this.gapMs);
    this.sent = true;
    return true;
  }

  /** Record what ZATCA answered (an HTTP code, or the error the job threw). */
  saw(answer: number | unknown) {
    if (answer === 429 || isZatcaRateLimited(answer)) this.stopped = true;
  }

  get rateLimited() { return this.stopped; }
}
