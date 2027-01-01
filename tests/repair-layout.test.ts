import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import type { Tx } from "@/lib/services/stock";
import { chosenLayout, createRepairLayout, deleteRepairLayout, saveLayoutChoice, saveLayoutSchema, saveRepairLayout } from "@/lib/services/repair-layouts";
import { buildThermalJob, encodeLabels } from "@/lib/print/label";
import { textWidth } from "@/lib/text-width";
import { designProblem, LAYOUT_FIELDS, LAYOUT_GROUPS, LAYOUT_STARTERS, layoutDesignSchema, layoutElSchema, layoutIdOf, layoutWarnings, placeEl, placeLayout, placeSticker, sampleValues, stickerTemplate, wrapText, type LayoutEl } from "@/lib/repair-layout";

const v = sampleValues();
const el = (o: Partial<LayoutEl>) => layoutElSchema.parse({ id: "x", k: "field", f: "jobNo", x: 2, y: 3, w: 40, h: 5, ...o });
const texts = (e: LayoutEl, vals = v) => placeEl(e, vals).flatMap((p) => (p.kind === "text" ? [p] : []));

describe("repair print layouts", () => {
  it("every field is offered once in the editor", () => {
    expect(LAYOUT_GROUPS.flatMap((g) => g.fields).sort()).toEqual(Object.keys(LAYOUT_FIELDS).sort());
  });
  it("puts a field where it was dropped, with its words before", () => {
    expect(texts(el({ pre: "Job " }))[0]).toMatchObject({ xMm: 2, yMm: 3, wMm: 40, text: "Job JOB-26-0041", align: "left" });
    expect(texts(el({ pre: "Job " }), sampleValues({ jobNo: "" }))).toEqual([]); // no value: the words before don't print alone
  });
  it("too long: smaller letters, more lines or cut", () => {
    const long = sampleValues({ problem: "Battery drains fast and the back glass is cracked near the camera, also no sound from the speaker when a call comes in and it gets hot while charging" });
    const base = { f: "problem" as const, w: 40, h: 12, pt: 9 };
    const full = 9 * 0.3528;
    const small = texts(el({ ...base, fit: "shrink" }), long);
    expect(small).toHaveLength(1); expect(small[0]!.hMm).toBeLessThan(full); expect(small[0]!.hMm).toBeGreaterThanOrEqual(full * 0.6 - 0.01);
    // more lines first, then smaller letters so that all of it prints
    const all = texts(el({ ...base, fit: "wrap" }), long);
    expect(all.map((l) => l.text).join(" ")).toBe(long.problem);
    expect(all[0]!.hMm).toBeLessThan(full); expect(all.at(-1)!.yMm + all.at(-1)!.hMm).toBeLessThanOrEqual(3 + 12 + 0.05);
    const d = (e: LayoutEl) => layoutWarnings(layoutDesignSchema.parse({ w: 60, h: 30, els: [e] }), long).filter((w) => /cut off/.test(w)).length;
    expect([d(el({ ...base, fit: "wrap" })), d(el({ ...base, h: 6, fit: "wrap" })), d(el({ ...base, fit: "shrink" })), d(el({ ...base, fit: "cut" }))]).toEqual([0, 1, 1, 0]);
    const lines = texts(el({ ...base, h: 6, fit: "wrap" }), long);
    expect(lines.at(-1)!.text.endsWith("...")).toBe(true);
    for (const l of lines) expect(textWidth(l.text.replace(/\.\.\.$/, ""), false) * l.hMm).toBeLessThanOrEqual(40);
    for (const l of lines) expect(l.yMm + l.hMm).toBeLessThanOrEqual(3 + 6 + 0.05);
    expect(texts(el({ ...base, fit: "cut" }), long)[0]!.hMm).toBeCloseTo(full, 1);
  });
  it("the ready A5 card has room for everything the New job form asks", () => {
    const on = new Set(LAYOUT_STARTERS["card-a5"]!.design.els.map((e) => e.f));
    for (const f of ["tech", "priority", "colour", "imei", "imei2", "refNo", "problem", "handed", "missing", "condition", "risks", "ownWarranty", "ownWarrantyTill", "lock", "estimate", "advance", "promised"] as const) expect(on.has(f), f).toBe(true);
  });
  it("wraps by words, keeps line breaks and splits a very long word", () => {
    expect(wrapText("one two\nthree", 100, false)).toEqual(["one two", "three"]);
    expect(wrapText("a".repeat(50), 10, false).join("")).toBe("a".repeat(50));
  });
  it("warns about the paper's edge and codes that won't scan", () => {
    const d = layoutDesignSchema.parse({ w: 50, h: 30, els: [el({ x: 20 }), el({ id: "b", k: "bar", f: null, w: 20 }), el({ id: "q", k: "track", f: null, w: 5, h: 5 })] });
    const w = layoutWarnings(d, v);
    expect(w.some((x) => /Job number goes past/.test(x))).toBe(true);
    expect(w.some((x) => /barcode is too narrow/.test(x))).toBe(true);
    expect(w.some((x) => /QR to track the job is too small/.test(x))).toBe(true);
  });
  it("the ready layouts fit their paper and scan", () => {
    const at = (id: string, k: "field" | "box", x: number) => layoutElSchema.parse({ id, k, f: k === "field" ? (id === "a" ? "customer" : "mobileEnd") : null, x, y: 2, w: 20, h: 4 });
    const over = (...els: LayoutEl[]) => layoutWarnings(layoutDesignSchema.parse({ w: 50, h: 30, els }), v).filter((t) => t.includes("on top of each other")).length;
    expect([over(at("a", "field", 2), at("b", "field", 15)), over(at("a", "field", 2), at("b", "field", 22)), over(at("a", "field", 2), at("b", "box", 2))]).toEqual([1, 0, 0]);
    for (const [k, s] of Object.entries(LAYOUT_STARTERS)) { expect(layoutWarnings(s.design, v), k).toEqual([]); expect(designProblem(s.kind, s.design), k).toBeNull(); expect(new Set(s.design.els.map((e) => e.id)).size, k).toBe(s.design.els.length); }
  });
  it("a signature is for the card only", () => {
    const d = layoutDesignSchema.parse({ w: 50, h: 30, els: [el({ k: "sign", f: null })] });
    expect(designProblem("sticker", d)?.message).toMatch(/signature/);
    const signed = sampleValues({ sign: "https://x/s.png" });
    expect(placeLayout(d, signed)).toHaveLength(1); expect(placeSticker(d, signed)).toEqual([]);
  });
  it("prints on both kinds of label printer: words on the right, a line, a barcode", () => {
    const d = layoutDesignSchema.parse({ w: 50, h: 30, across: 2, gap: 2, side: 1, els: [el({ al: "right" }), el({ id: "l", k: "line", f: null, x: 0, y: 10, w: 50, h: 0.5 }), el({ id: "b", k: "bar", f: null, y: 12, w: 46, h: 8 })] });
    const t = stickerTemplate(d, "Mine");
    const { job, labels } = buildThermalJob(t, [{ key: "a", qty: 2, els: placeSticker(d, v) }], { shop: "", sym: "" });
    expect([job.widthMm, job.heightMm, labels]).toEqual([104, 30, 2]);
    const p = { dpi: 203, darkness: 8, speed: 4, offsetXMm: 0, offsetYMm: 0, gapMm: null };
    const tspl = encodeLabels(job, { profile: "tspl", ...p }), zpl = encodeLabels(job, { profile: "zpl", ...p });
    expect(tspl).toContain('"JOB-26-0041"'); expect(tspl).toMatch(/BAR 8,80,400,4/); expect(tspl).toContain('BARCODE');
    expect(zpl).toContain(",1,0,R^FH^FDJOB-26-0041"); expect(zpl).toContain("^GB400,4,4^FS"); expect(zpl).toContain("^BCN");
  });
  it("reads the layout from the print link", () => { expect([layoutIdOf("L12"), layoutIdOf("12"), layoutIdOf("builtin"), layoutIdOf(null)]).toEqual([12, null, null, null]); });
});

// ---------- the database ----------
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try { await db.transaction(async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); }
  finally { await client.end(); }
}
async function fixture(tx: Tx) {
  const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
  const bid = Number(biz!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} limit 1`);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
  const session = { user: { id: Number(usr!.id) }, business: { id: bid, name: "Test shop", settings: {} } } as unknown as Session;
  const choices = async () => (await tx.execute<{ kind: "card" | "sticker"; location_id: number | null; layout_id: number | null }>(sql`select kind, location_id::int, layout_id::int from repair_layout_choices where business_id = ${bid} order by id`)).map((r) => ({ kind: r.kind, locationId: r.location_id, layoutId: r.layout_id }));
  return { bid, session, L: Number(loc!.id), choices };
}

run("repair layouts in the database", () => {
  it("makes, copies, saves with versions, and refuses a stale save", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const { session, bid } = await fixture(tx);
      const a = await createRepairLayout(tx, session, { kind: "sticker", name: "Bag", starter: "sticker-barcode" });
      await expect(createRepairLayout(tx, session, { kind: "sticker", name: "BAG", starter: "sticker-qr" })).rejects.toThrow(/already a layout/);
      await expect(createRepairLayout(tx, session, { kind: "card", name: "X", starter: "sticker-qr" })).rejects.toThrow(/start from/);
      await expect(createRepairLayout(tx, session, { kind: "card", name: "X", starter: "constructor" })).rejects.toThrow(/start from/);
      const design = { ...LAYOUT_STARTERS["sticker-barcode"]!.design, w: 60 };
      expect(await saveRepairLayout(tx, session, { id: a.id, name: "Bag", version: 1, design })).toEqual({ version: 2 });
      await expect(saveRepairLayout(tx, session, { id: a.id, name: "Bag", version: 1, design })).rejects.toThrow(/meanwhile/);
      const b = await createRepairLayout(tx, session, { kind: "sticker", name: "Bag 2", fromId: a.id });
      const rows = await tx.execute<{ id: number; w: number }>(sql`select id::int, (design->>'w')::float as w from repair_layouts where business_id = ${bid} and id in (${a.id}, ${b.id}) order by id`);
      expect(rows.map((r) => r.w)).toEqual([60, 60]);
      for (let v = 2; v <= 24; v++) await saveRepairLayout(tx, session, { id: a.id, name: "Bag", version: v, design });
      const [n] = await tx.execute<{ n: number; lo: number }>(sql`select count(*)::int as n, min(version)::int as lo from repair_layout_versions where layout_id = ${a.id}`);
      expect(n).toEqual({ n: 20, lo: 6 });
    });
  });
  it("keeps the form picture unless told otherwise", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const { session } = await fixture(tx);
      const { id } = await createRepairLayout(tx, session, { kind: "card", name: "Form", starter: "card-form" });
      const design = LAYOUT_STARTERS["card-form"]!.design, scan = "data:image/jpeg;base64,AAAA";
      const scanNow = async () => (await tx.execute<{ scan: string | null }>(sql`select scan from repair_layouts where id = ${id}`))[0]!.scan;
      await saveRepairLayout(tx, session, { id, name: "Form", version: 1, design, scan }); expect(await scanNow()).toBe(scan);
      await saveRepairLayout(tx, session, { id, name: "Form", version: 2, design }); expect(await scanNow()).toBe(scan);
      await saveRepairLayout(tx, session, { id, name: "Form", version: 3, design, scan: null }); expect(await scanNow()).toBeNull();
      expect(saveLayoutSchema.safeParse({ id, name: "Form", version: 4, design, scan: "https://elsewhere/x.png" }).success).toBe(false);
      expect(saveLayoutSchema.safeParse({ id, name: "Form", version: 4, design, scan: "data:image/svg+xml;base64,AAAA" }).success).toBe(false);
    });
  });
  it("a branch prints its own choice, else every branch's; deleting goes back to the standard one", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const { session, L, choices } = await fixture(tx);
      const a = await createRepairLayout(tx, session, { kind: "card", name: "A", starter: "card-a5" }), b = await createRepairLayout(tx, session, { kind: "card", name: "B", starter: "card-a5" });
      expect(chosenLayout(await choices(), "card", L)).toBeNull();
      await saveLayoutChoice(tx, session, { kind: "card", locationId: null, choice: a.id });
      await saveLayoutChoice(tx, session, { kind: "card", locationId: L, choice: b.id });
      expect([chosenLayout(await choices(), "card", L), chosenLayout(await choices(), "card", -1), chosenLayout(await choices(), "sticker", L)]).toEqual([b.id, a.id, null]);
      await saveLayoutChoice(tx, session, { kind: "card", locationId: L, choice: "standard" });
      expect(chosenLayout(await choices(), "card", L)).toBeNull();
      await saveLayoutChoice(tx, session, { kind: "card", locationId: L, choice: "" });
      expect(chosenLayout(await choices(), "card", L)).toBe(a.id);
      await expect(saveLayoutChoice(tx, session, { kind: "sticker", locationId: null, choice: a.id })).rejects.toThrow(/no longer exists/);
      await deleteRepairLayout(tx, session, a.id);
      expect(chosenLayout(await choices(), "card", L)).toBeNull();
      await expect(deleteRepairLayout(tx, session, a.id)).rejects.toThrow(/no longer exists/);
    });
  });
  it("another business can't touch it", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const { session, bid } = await fixture(tx);
      const a = await createRepairLayout(tx, session, { kind: "card", name: "Mine", starter: "card-a5" });
      const other = { ...session, business: { ...session.business!, id: bid + 1_000_000 } } as Session;
      await expect(saveRepairLayout(tx, other, { id: a.id, name: "Theirs", version: 1, design: LAYOUT_STARTERS["card-a5"]!.design })).rejects.toThrow(/no longer exists/);
      await expect(deleteRepairLayout(tx, other, a.id)).rejects.toThrow(/no longer exists/);
      await expect(createRepairLayout(tx, other, { kind: "card", name: "Copy", fromId: a.id })).rejects.toThrow(/no longer exists/);
    });
  });
});
