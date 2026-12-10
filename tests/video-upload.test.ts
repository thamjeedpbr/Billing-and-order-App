import { afterEach, describe, expect, it, vi } from "vitest";
import { bitrateFor, PIECE, pieceOf, received, toStore, toYoutube } from "@/components/video/video-upload";

// docs/30 §4: a recording sent in pieces carries on after the line drops, and is never sent twice
type Req = { method: string; url: string; headers: Record<string, string>; size: number };
function fake(answers: Array<{ status: number; range?: string; body?: string }>) {
  const log: Req[] = [];
  class X {
    status = 0; responseText = ""; upload = {} as { onprogress?: (e: { loaded: number }) => void }; h: Record<string, string> = {}; m = ""; u = ""; r: string | undefined;
    onload?: () => void; onerror?: () => void;
    open(m: string, u: string) { this.m = m; this.u = u; }
    setRequestHeader(k: string, v: string) { this.h[k] = v; }
    getAllResponseHeaders() { return this.r ? "range: x" : ""; }
    getResponseHeader() { return this.r ?? null; }
    send(b: Blob | null) {
      log.push({ method: this.m, url: this.u, headers: this.h, size: b?.size ?? 0 });
      const a = answers.shift()!; this.status = a.status; this.r = a.range; this.responseText = a.body ?? "";
      queueMicrotask(() => (a.status ? this.onload?.() : this.onerror?.()));
    }
  }
  vi.stubGlobal("XMLHttpRequest", X); vi.stubGlobal("setTimeout", ((f: () => void) => { queueMicrotask(f); return 0; }) as never);
  return log;
}
afterEach(() => vi.unstubAllGlobals());
const blob = (n: number) => new Blob([new Uint8Array(n)]);

describe("video upload", () => {
  it("cuts pieces and reads what arrived", () => {
    expect(pieceOf(0, 10)).toEqual({ end: 10, range: "bytes 0-9/10" });
    expect(pieceOf(PIECE, PIECE + 5).range).toBe(`bytes ${PIECE}-${PIECE + 4}/${PIECE + 5}`);
    expect(received("bytes=0-99")).toBe(100); expect(received(null)).toBe(0);
  });
  it("asks what arrived after a drop and goes on from there", async () => {
    const size = PIECE + 100;
    const log = fake([{ status: 0 }, { status: 308, range: "bytes=0-999" }, { status: 308, range: `bytes=0-${PIECE + 49}` }, { status: 200, body: '{"id":"abcdef12345"}' }]);
    expect(await toYoutube("u", blob(size), "video/mp4", () => undefined)).toEqual({ id: "abcdef12345", error: null });
    expect(log.map((x) => x.headers["content-range"])).toEqual([`bytes 0-${PIECE - 1}/${size}`, `bytes */${size}`, `bytes 1000-${size - 1}/${size}`, `bytes ${PIECE + 50}-${size - 1}/${size}`]);
  });
  it("a finished upload asked about again gives the video, not a second one", async () => {
    const log = fake([{ status: 200, body: '{"id":"abcdef12345"}' }]);
    expect((await toYoutube("u", blob(10), "video/mp4", () => undefined, true)).id).toBe("abcdef12345");
    expect(log).toHaveLength(1); expect(log[0]!.size).toBe(0);
  });
  it("says when the session is gone, and gives YouTube's own words", async () => {
    fake([{ status: 404 }]); expect((await toYoutube("u", blob(10), "video/mp4", () => undefined)).gone).toBe(true);
    fake([{ status: 403, body: '{"error":{"message":"quota"}}' }]); expect((await toYoutube("u", blob(10), "video/mp4", () => undefined)).error).toBe("quota");
  });
  it("file store: tries again, and takes 'already saved' as done", async () => {
    fake([{ status: 0 }, { status: 400, body: '{"ok":false,"message":"This video is already saved"}' }]);
    expect((await toStore(1, blob(10), "video/mp4", () => undefined)).ok).toBe(true);
    fake([{ status: 413 }]); expect((await toStore(1, blob(10), "video/mp4", () => undefined)).error).toMatch(/too large/);
  });
  it("keeps the longest video inside the file limit", () => {
    expect(bitrateFor(5, null)).toBe(2_000_000);
    expect(((bitrateFor(5, 50) + 96_000) * 300) / 8 / 1048576).toBeLessThanOrEqual(50);
  });
});
