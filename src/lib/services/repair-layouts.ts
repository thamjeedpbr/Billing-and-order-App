import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { logEvent } from "@/lib/db/log";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { mobileTail, problemText } from "@/lib/label-kinds";
import { deviceName } from "@/components/repairs/status";
import type { SavedLabelTemplate } from "@/lib/labels";
import { designProblem, LAYOUT_KINDS, LAYOUT_STARTERS, layoutDesignSchema, layoutWarnings, placeSticker, sampleValues, stickerTemplate, type LayoutDesign, type LayoutKind, type LayoutValues } from "@/lib/repair-layout";
import { publicShop } from "./public-docs";
import { itemFacts, itemTypeOf } from "./repair-items";
import { repairSettings } from "./repair-settings";
import type { getJob } from "./repair";
import type { Tx } from "./stock";

/**
 * Job cards and stickers the shop arranged itself (modules/repair.md §Print layouts): the layouts with their versions, which one
 * each branch prints, and what a job puts in the fields. The drawing is lib/repair-layout.ts.
 */
/** Amounts print without the currency sign: a printed form has its own, and "Words before" adds one. */
const num = (v: string) => Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const KEEP_VERSIONS = 20;
const MAX_SCAN = 1_500_000;
const kindSchema = z.enum(LAYOUT_KINDS);
const nameSchema = z.string().trim().min(1, "Name it").max(60, "At most 60 letters");
const idSchema = z.coerce.number().int().positive();

const mine = (bid: number, id: number) => and(eq(s.repairLayouts.id, id), eq(s.repairLayouts.businessId, bid), isNull(s.repairLayouts.deletedAt));
const audit = (tx: Tx, session: Session, entityId: number, action: string, changes: Record<string, unknown> = {}) =>
  logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "repair_layout", entityId, action, changes: changes as never });

export type RepairLayoutRow = { id: number; kind: LayoutKind; name: string; design: LayoutDesign; version: number; hasScan: boolean; updatedAt: string };
export type LayoutChoice = { kind: LayoutKind; locationId: number | null; layoutId: number | null };

const parsed = (d: unknown) => layoutDesignSchema.parse(d);

export async function listRepairLayouts(session: Session, kind?: LayoutKind): Promise<RepairLayoutRow[]> {
  const L = s.repairLayouts;
  const rows = await (await getDb()).select({ id: L.id, kind: L.kind, name: L.name, design: L.design, version: L.version, hasScan: sql<boolean>`${L.scan} is not null`, at: sql<string>`to_json(coalesce(${L.updatedAt}, ${L.createdAt}))#>>'{}'` })
    .from(L).where(and(eq(L.businessId, session.business!.id), isNull(L.deletedAt), kind ? eq(L.kind, kind) : undefined)).orderBy(sql`lower(${L.name})`, asc(L.id));
  return rows.map((r) => ({ id: r.id, kind: r.kind as LayoutKind, name: r.name, design: parsed(r.design), version: r.version, hasScan: r.hasScan, updatedAt: r.at }));
}

/** One layout for the editor: with its form picture and versions. */
export async function getRepairLayout(session: Session, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const db = await getDb();
  const [r] = await db.select().from(s.repairLayouts).where(mine(session.business!.id, id));
  if (!r) return null;
  const V = s.repairLayoutVersions;
  const versions = await db.select({ id: V.id, version: V.version, at: V.savedAt, by: s.users.firstName }).from(V).leftJoin(s.users, eq(s.users.id, V.savedBy))
    .where(and(eq(V.businessId, session.business!.id), eq(V.layoutId, id))).orderBy(desc(V.version), desc(V.id)).limit(KEEP_VERSIONS);
  return { id: r.id, kind: r.kind as LayoutKind, name: r.name, design: parsed(r.design), scan: r.scan, version: r.version, versions: versions.map((v) => ({ id: v.id, version: v.version, savedAt: v.at.toISOString(), by: v.by ?? "" })) };
}

async function assertName(tx: Tx, bid: number, kind: string, name: string, exceptId: number) {
  const [dup] = await tx.select({ id: s.repairLayouts.id }).from(s.repairLayouts).where(and(eq(s.repairLayouts.businessId, bid), eq(s.repairLayouts.kind, kind), isNull(s.repairLayouts.deletedAt), sql`lower(${s.repairLayouts.name}) = lower(${name})`, sql`${s.repairLayouts.id} <> ${exceptId}`)).limit(1);
  if (dup) throw new AppError(`There is already a layout called "${name}"`, "name");
}
async function addVersion(tx: Tx, session: Session, layoutId: number, version: number, design: LayoutDesign) {
  const bid = session.business!.id;
  await tx.insert(s.repairLayoutVersions).values({ businessId: bid, layoutId, version, design, savedBy: session.user.id });
  await tx.execute(sql`delete from repair_layout_versions where business_id = ${bid} and layout_id = ${layoutId} and version <= ${version - KEEP_VERSIONS}`);
}

/** A new layout: from a ready one (`starter`) or a copy of the shop's own (`fromId`). */
export const createLayoutSchema = z.object({ kind: kindSchema, name: nameSchema, starter: z.string().max(30).optional(), fromId: idSchema.optional() });
export async function createRepairLayout(tx: Tx, session: Session, input: z.infer<typeof createLayoutSchema>) {
  const bid = session.business!.id;
  let design: LayoutDesign, scan: string | null = null;
  if (input.fromId) {
    const [src] = await tx.select().from(s.repairLayouts).where(mine(bid, input.fromId));
    if (!src || src.kind !== input.kind) throw new AppError("That layout no longer exists");
    design = parsed(src.design); scan = src.scan;
  } else {
    const st = Object.hasOwn(LAYOUT_STARTERS, input.starter ?? "") ? LAYOUT_STARTERS[input.starter!] : undefined;
    if (!st || st.kind !== input.kind) throw new AppError("Pick what to start from", "starter");
    design = st.design;
  }
  await assertName(tx, bid, input.kind, input.name, 0);
  const [r] = await tx.insert(s.repairLayouts).values({ businessId: bid, kind: input.kind, name: input.name, design, scan, createdBy: session.user.id }).returning({ id: s.repairLayouts.id });
  await addVersion(tx, session, r!.id, 1, design);
  await audit(tx, session, r!.id, "created", { kind: input.kind, name: input.name });
  return { id: r!.id };
}

/** `scan`: left out = as it was, null = taken off, else the new picture. `version` = the one the editor opened. */
export const saveLayoutSchema = z.object({
  id: idSchema, name: nameSchema, version: z.coerce.number().int().positive(), design: layoutDesignSchema,
  scan: z.string().max(MAX_SCAN, "That picture is too big. Use a smaller one.").regex(/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/, "Pick a photo or picture").nullable().optional(),
});
export async function saveRepairLayout(tx: Tx, session: Session, input: z.infer<typeof saveLayoutSchema>) {
  const bid = session.business!.id;
  const [cur] = await tx.select().from(s.repairLayouts).where(mine(bid, input.id)).for("update");
  if (!cur) throw new AppError("That layout no longer exists");
  if (cur.version !== input.version) throw new AppError("Someone saved this layout meanwhile. Reload to see their changes.");
  const bad = designProblem(cur.kind as LayoutKind, input.design);
  if (bad) throw new AppError(bad.message, bad.field);
  await assertName(tx, bid, cur.kind, input.name, cur.id);
  const version = cur.version + 1;
  await tx.update(s.repairLayouts).set({ name: input.name, design: input.design, version, updatedAt: new Date(), ...(input.scan === undefined ? {} : { scan: cur.kind === "card" ? input.scan : null }) }).where(mine(bid, cur.id));
  await addVersion(tx, session, cur.id, version, input.design);
  await audit(tx, session, cur.id, "updated", { name: input.name, version });
  return { version };
}

/** The arrangement of an earlier save (the editor loads it; Save keeps it as a new version). */
export async function layoutVersionDesign(session: Session, id: number, versionId: number) {
  const V = s.repairLayoutVersions;
  const [v] = await (await getDb()).select({ design: V.design }).from(V).innerJoin(s.repairLayouts, eq(s.repairLayouts.id, V.layoutId)).where(and(eq(V.id, versionId), mine(session.business!.id, id)));
  if (!v) throw new AppError("That version is not kept");
  return parsed(v.design);
}

/** Delete: branches that printed it go back to the standard one. */
export async function deleteRepairLayout(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const r = await tx.update(s.repairLayouts).set({ deletedAt: new Date(), updatedAt: new Date() }).where(mine(bid, id)).returning({ name: s.repairLayouts.name });
  if (!r.length) throw new AppError("That layout no longer exists");
  await tx.delete(s.repairLayoutChoices).where(and(eq(s.repairLayoutChoices.businessId, bid), eq(s.repairLayoutChoices.layoutId, id)));
  await audit(tx, session, id, "deleted", { name: r[0]!.name });
}

// ---------- which layout prints ----------
export async function listLayoutChoices(session: Session): Promise<LayoutChoice[]> {
  const C = s.repairLayoutChoices;
  const rows = await (await getDb()).select({ kind: C.kind, locationId: C.locationId, layoutId: C.layoutId, gone: sql<boolean>`${C.layoutId} is not null and ${s.repairLayouts.id} is null` }).from(C)
    .leftJoin(s.repairLayouts, and(eq(s.repairLayouts.id, C.layoutId), isNull(s.repairLayouts.deletedAt))).where(eq(C.businessId, session.business!.id));
  return rows.map((r) => ({ kind: r.kind as LayoutKind, locationId: r.locationId, layoutId: r.gone ? null : r.layoutId }));
}
/** `choice`: "" = the same as every branch · "standard" · a layout's id. */
export const layoutChoiceSchema = z.object({ kind: kindSchema, locationId: idSchema.nullable().default(null), choice: z.union([z.literal(""), z.literal("standard"), idSchema]) });
export async function saveLayoutChoice(tx: Tx, session: Session, input: z.infer<typeof layoutChoiceSchema>) {
  const bid = session.business!.id, C = s.repairLayoutChoices;
  if (input.locationId) {
    const [l] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid)));
    if (!l) throw new AppError("Unknown branch", "locationId");
  }
  const layoutId = typeof input.choice === "number" ? input.choice : null;
  if (layoutId) {
    const [l] = await tx.select({ kind: s.repairLayouts.kind }).from(s.repairLayouts).where(mine(bid, layoutId));
    if (l?.kind !== input.kind) throw new AppError("That layout no longer exists", "choice");
  }
  if (input.choice === "") await tx.delete(C).where(and(eq(C.businessId, bid), eq(C.kind, input.kind), input.locationId ? eq(C.locationId, input.locationId) : isNull(C.locationId)));
  else await tx.execute(sql`insert into repair_layout_choices (business_id, kind, location_id, layout_id) values (${bid}, ${input.kind}, ${input.locationId}, ${layoutId})
    on conflict (business_id, kind, (coalesce(location_id, 0))) do update set layout_id = excluded.layout_id, updated_at = now()`);
  await audit(tx, session, layoutId ?? 0, "chosen", { kind: input.kind, locationId: input.locationId, choice: input.choice });
}

/** The layout a branch prints: its own choice, else every branch's; null = the standard one. */
export function chosenLayout(choices: LayoutChoice[], kind: LayoutKind, locationId: number): number | null {
  const of = (l: number | null) => choices.find((c) => c.kind === kind && c.locationId === l);
  return (of(locationId) ?? of(null))?.layoutId ?? null;
}
/** What a print page needs: the layout to use (`asked` = picked on the page) and the shop's others to switch to. */
export async function layoutFor(session: Session, kind: LayoutKind, locationId: number, asked: number | null) {
  const layouts = await listRepairLayouts(session, kind);
  if (!layouts.length) return { layouts, layout: null };
  const id = asked && layouts.some((l) => l.id === asked) ? asked : chosenLayout(await listLayoutChoices(session), kind, locationId);
  return { layouts, layout: layouts.find((l) => l.id === id) ?? null };
}

// ---------- what a job puts in the fields ----------
type Job = NonNullable<Awaited<ReturnType<typeof getJob>>>;
/** Never the lock itself (only that one was given), costs or staff notes — the same facts the standard job card shows. `signs`: job id → signature picture. */
export async function jobLayoutValues(session: Session, jobs: Job[], origin: string, signs: Map<number, string> = new Map()): Promise<LayoutValues[]> {
  if (!jobs.length) return [];
  const b = session.business!, tz = b.timeZone || null, country = businessCountry(b);
  const settings = repairSettings(b.settings);
  const shop = await publicShop(b.id, { locationId: jobs[0]!.job.locationId });
  const day = (d: Date | null) => (d ? fmtDate(d, tz) : ""), time = (d: Date | null) => (d ? fmtDateTime(d, tz) : "");
  const cash = (v: string | null | undefined) => (Number(v ?? 0) > 0 ? num(v!) : "");
  // "1 of 2" counts the whole batch, also when only one sticker of it is printed
  const batches = [...new Set(jobs.flatMap((j) => (j.job.batchNo ? [j.job.batchNo] : [])))];
  const rows = batches.length ? await (await getDb()).select({ id: s.repairJobs.id, batchNo: s.repairJobs.batchNo }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, b.id), inArray(s.repairJobs.batchNo, batches), isNull(s.repairJobs.deletedAt))).orderBy(asc(s.repairJobs.id)) : [];
  return jobs.map(({ job, customer, locationName, technicianName, createdByName, money }) => {
    const mates = rows.filter((r) => r.batchNo === job.batchNo), internal = !!job.isInternal;
    const mobile = internal ? null : customer?.mobile ?? null;
    return {
      jobNo: job.jobNo, batchNo: mates.length > 1 ? job.batchNo ?? "" : "", itemNo: mates.length > 1 ? `${mates.findIndex((r) => r.id === job.id) + 1} of ${mates.length}` : "1 of 1",
      received: day(job.createdAt), receivedTime: time(job.createdAt), promised: day(job.promisedAt), promisedTime: time(job.promisedAt), tech: technicianName ?? "", takenBy: createdByName ?? "",
      priority: job.priority === "express" ? "Express" : job.priority && job.priority !== "normal" ? "Urgent" : "",
      customer: customer?.name ?? "", mobile: mobile ? showPhone(mobile, country) : "", mobileEnd: mobile ? mobileTail(mobile) ?? "" : "", address: internal ? "" : customer?.address ?? "",
      item: deviceName({ ...job, colour: null }), itemType: itemTypeOf(settings.itemTypes, job.deviceType).label, colour: job.colour ?? "", imei: job.imei ?? "", imei2: job.imei2 ?? "", refNo: settings.refLabel ? job.refNo ?? "" : "",
      details: itemFacts(itemTypeOf(settings.itemTypes, job.deviceType), { imei: null, imei2: null, itemDetails: job.itemDetails }).map((x) => `${x.label}: ${x.value}`).join(", "),
      problem: problemText(job.problems, job.description), handed: job.accessoriesIn.join(", "), missing: job.missingItems?.join(", ") ?? "",
      condition: Object.entries(job.condition ?? {}).filter(([, a]) => a != null).map(([q, a]) => `${q}: ${a ? "yes" : "no"}`).join(", "), risks: job.risks.join(", "), warranty: job.isWarranty ? "Warranty" : "",
      ownWarranty: job.intakeWarranty ? ["Under warranty", job.intakeWarrantyNote].filter(Boolean).join(", ") : "", ownWarrantyTill: job.intakeWarranty && job.intakeWarrantyUntil ? fmtDate(job.intakeWarrantyUntil, tz) : "",
      lock: job.hasLock ? `Given (${job.lockType})` : "", pickup: job.pickup?.pickup?.address ?? "", drop: job.pickup?.drop?.address ?? "",
      estimate: cash(job.estimate), advance: cash(money.advanceTaken), total: cash(money.total),
      // before there is a bill, what is left of the estimate
      balance: Number(money.total) > 0 ? num(money.due) : cash(String(Math.max(Number(job.estimate ?? 0) - Number(money.advanceTaken), 0))),
      shop: b.name, branch: locationName, shopPhone: shop?.mobile ? showPhone(shop.mobile, country) : "", shopAddress: shop?.address ?? "", terms: settings.cardTerms ?? "",
      track: internal ? "" : `${origin}/t/${job.publicToken}`, sign: internal ? "" : signs.get(job.id) ?? "",
    };
  });
}

/** A sticker layout's paper, as the label pages and label printers take it (0 = not one of the label templates). */
export const layoutTemplate = (l: { name: string; design: LayoutDesign }): SavedLabelTemplate => ({ ...stickerTemplate(l.design, l.name), id: 0, isDefault: false });
/** One sticker with made-up details, for Test print. */
export function sampleLabels(l: { name: string; design: LayoutDesign }, shop: string) {
  const v = sampleValues({ shop });
  return { template: layoutTemplate(l), items: [{ key: "sample", qty: 1, els: placeSticker(l.design, v) }], warnings: layoutWarnings(l.design, v) };
}
