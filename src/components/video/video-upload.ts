/**
 * Sending a recording (docs/30 §4). YouTube: its resumable protocol in 8 MB pieces — a dropped connection asks how much
 * arrived and carries on from there instead of starting again. File store: one POST, tried again when the line drops.
 * Pure apart from XMLHttpRequest, so the piece arithmetic is tested.
 */
export const PIECE = 8 * 1024 * 1024; // a multiple of 256 KB, as YouTube asks
export const TRIES = 6;

/** The next piece from `at`: its header and end. */
export const pieceOf = (at: number, size: number) => { const end = Math.min(at + PIECE, size); return { end, range: `bytes ${at}-${end - 1}/${size}` }; };
/** How many bytes the server has, from its `Range: bytes=0-N` answer (none yet = no header). */
export const received = (range: string | null | undefined) => { const m = /bytes=0-(\d+)/.exec(range ?? ""); return m ? Number(m[1]) + 1 : 0; };
export const waitMs = (tryNo: number) => Math.min(30_000, 1000 * 2 ** tryNo);

type Answer = { status: number; range: string | null; body: string };
function put(url: string, body: Blob | null, headers: Record<string, string>, onSent?: (n: number) => void, method = "PUT"): Promise<Answer> {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    if (onSent) x.upload.onprogress = (e) => onSent(e.loaded);
    x.onload = () => { let range: string | null = null; try { range = /^range:/im.test(x.getAllResponseHeaders()) ? x.getResponseHeader("range") : null; } catch { /* not exposed */ } resolve({ status: x.status, range, body: x.responseText }); };
    x.onerror = x.onabort = x.ontimeout = () => resolve({ status: 0, range: null, body: "" });
    x.send(body);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Back online, or after the wait. */
const pause = (ms: number) => Promise.race([sleep(ms), new Promise((r) => { if (typeof window !== "undefined" && !navigator.onLine) window.addEventListener("online", r, { once: true }); })]);

/** `gone`: the upload session no longer exists — start a new one. */
export async function toYoutube(url: string, blob: Blob, type: string, progress: (pct: number) => void, resume = false): Promise<{ id: string | null; error: string | null; gone?: boolean }> {
  const size = blob.size; let at = 0, fails = 0, ask = resume;
  for (;;) {
    let r: Answer;
    if (ask) r = await put(url, null, { "content-range": `bytes */${size}` });
    else { const p = pieceOf(at, size); r = await put(url, blob.slice(at, p.end), { "content-type": type, "content-range": p.range }, (n) => progress(Math.min(99, Math.round((100 * (at + n)) / size)))); }
    if (r.status === 200 || r.status === 201) {
      try { const id = (JSON.parse(r.body) as { id?: string }).id; return id ? { id, error: null } : { id: null, error: "YouTube didn't return the video" }; } catch { return { id: null, error: "YouTube didn't return the video" }; }
    }
    if (r.status === 308) {
      const got = received(r.range);
      // the answer's Range may be hidden from the page: then the piece just sent is taken as received
      at = r.range ? got : ask ? 0 : pieceOf(at, size).end;
      ask = false; fails = 0; progress(Math.round((100 * at) / size)); continue;
    }
    if (r.status === 404 || r.status === 410) return { id: null, error: "The upload ran out of time", gone: true };
    if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      let m = ""; try { m = (JSON.parse(r.body) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* not JSON */ }
      return { id: null, error: m || `YouTube answered ${r.status}` };
    }
    if (++fails > TRIES) return { id: null, error: "The connection kept dropping" };
    ask = true; await pause(waitMs(fails));
  }
}

export async function toStore(id: number, blob: Blob, type: string, progress: (pct: number) => void): Promise<{ ok: boolean; error: string | null }> {
  for (let n = 1; ; n++) {
    const r = await put(`/api/video/upload?id=${id}`, blob, { "content-type": type }, (sent) => progress(Math.min(99, Math.round((100 * sent) / blob.size))), "POST");
    let j: { ok?: boolean; message?: string } = {}; try { j = JSON.parse(r.body) as typeof j; } catch { /* a proxy's page */ }
    // the file arrived but its answer was lost: the second try hears "already saved"
    if (j.ok || (n > 1 && /already saved/i.test(j.message ?? ""))) return { ok: true, error: null };
    if (r.status >= 400 && r.status < 500) return { ok: false, error: j.message ?? (r.status === 413 ? "The video is too large for the server" : "The video could not be saved") };
    if (n >= TRIES) return { ok: false, error: j.message ?? "The connection kept dropping" };
    await pause(waitMs(n));
  }
}

/** Bits per second that keep `minutes` inside `maxMb` (file store), between 600 kbit/s and 2 Mbit/s. */
export const bitrateFor = (minutes: number, maxMb: number | null) => (maxMb ? Math.max(600_000, Math.min(2_000_000, Math.floor((maxMb * 1024 * 1024 * 8 * 0.9) / (minutes * 60)) - 96_000)) : 2_000_000);
