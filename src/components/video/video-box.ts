"use client";
import type { VideoEntity } from "@/lib/db/schema/video";

/**
 * The browser's own box (IndexedDB) for recordings that haven't reached the server: every second of a recording is put
 * here as it is made, so a closed tab, a flat battery or no internet doesn't lose it. Emptied once the upload is done.
 */
export type VideoCtx = { /** business + user: another login on this browser doesn't see it */ scope: string; shop: string; subject: string; staff: string; maxMinutes: number; maxMb: number | null; /** uploads left today */ left: number; showDefault: boolean; provider: "youtube" | "storage"; channelTitle: string | null };
export type Kept = {
  key: string; scope: string; entity: VideoEntity; entityId: number; stage: string; subject: string; type: string; sec: number | null; show: boolean; at: number;
  /** false while recording (a tab that closed mid-way leaves it like this) */ whole: boolean;
  /** the server's row and YouTube's upload session, once started */ videoId?: number; uploadUrl?: string | null;
};
const open = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open("video-evidence", 1);
  r.onupgradeneeded = () => { r.result.createObjectStore("recs", { keyPath: "key" }); r.result.createObjectStore("pieces", { keyPath: ["key", "n"] }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
let dbp: Promise<IDBDatabase> | null = null;
const db = () => (dbp ??= open().catch((e) => { dbp = null; throw e; }));
async function run<T>(store: "recs" | "pieces", mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((ok, no) => { const t = d.transaction(store, mode); const r = f(t.objectStore(store)); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); });
}
const all = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
/** Every call is best effort: a private window without IndexedDB still records, from memory. */
const quiet = <T>(p: Promise<T>, or: T) => p.catch(() => or);
export const box = {
  save: (k: Kept) => quiet(run("recs", "readwrite", (s) => s.put(k)).then(() => true), false),
  piece: (key: string, n: number, blob: Blob) => quiet(run("pieces", "readwrite", (s) => s.put({ key, n, blob })).then(() => true), false),
  list: () => quiet(run("recs", "readonly", (s) => s.getAll() as IDBRequest<Kept[]>), [] as Kept[]),
  blob: async (k: Kept) => { const p = await quiet(run("pieces", "readonly", (s) => s.getAll(all(k.key)) as IDBRequest<Array<{ blob: Blob }>>), []); return p.length ? new Blob(p.map((x) => x.blob), { type: k.type }) : null; },
  drop: async (key: string) => { await quiet(run("pieces", "readwrite", (s) => s.delete(all(key))), undefined); await quiet(run("recs", "readwrite", (s) => s.delete(key)), undefined); },
};
