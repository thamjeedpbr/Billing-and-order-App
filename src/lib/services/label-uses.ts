import "server-only";
import { DEFAULT_ITEM_TYPES } from "./repair-items";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import { layoutContent, type PlacedLabel, type SavedLabelTemplate } from "@/lib/labels";
import { labelUsesOf, repairStickerContent, templateForUse, usedTagContent } from "@/lib/label-kinds";
import { fmt } from "@/components/documents/money";
import { displayTimeZone } from "@/lib/format";
import { listLabelTemplates } from "./labels";
import { getDevice } from "./used-devices";
import { gradeLabel, usedDeviceSettings } from "./used-devices-config";
import { batchJobIds, getJob } from "./repair";
import { layoutIdOf, layoutWarnings, placeSticker } from "@/lib/repair-layout";
import { jobLayoutValues, layoutFor, layoutTemplate } from "./repair-layouts";

/**
 * The used-phone price tag and the repair job sticker on the shop's label templates (lib/label-kinds.ts). The print
 * pages and the "Print to label printer" action both build the labels here, so the paper and the label printer agree.
 * `template` null = the shop prints these with the built-in layout (no templates, or chosen so).
 */
export type UseLabels<D> = { template: SavedLabelTemplate | null; templates: SavedLabelTemplate[]; items: Array<PlacedLabel & { qty: number }>; warnings: string[]; data: D };

const MAX_TAGS = 50;

/** A used phone's price tag, `qty` copies (1–50). Null when the phone isn't there (or not at the user's locations). */
export async function usedTagLabels(session: Session, serialId: number, qty: number, t?: string | null) {
  const d = Number.isInteger(serialId) && serialId > 0 ? await getDevice(await getDb(), session, serialId) : null;
  if (!d) return null;
  const b = session.business!;
  const settings = usedDeviceSettings(b.settings as Record<string, unknown> | null);
  const templates = await listLabelTemplates(session);
  const template = templateForUse(templates, labelUsesOf(b.settings).usedTag, t);
  const n = Math.min(Math.max(Math.floor(qty) || 1, 1), MAX_TAGS);
  const out: UseLabels<{ device: typeof d; settings: typeof settings; qty: number }> = { template, templates, items: [], warnings: [], data: { device: d, settings, qty: n } };
  if (!template) return out;
  const l = layoutContent(usedTagContent({
    shop: b.name, model: [d.brand, d.model].filter(Boolean).join(" ") || d.productName, storage: d.storage, ram: d.ram, colour: d.colour,
    grade: d.grade, gradeName: d.grade ? gradeLabel(settings.grades, d.grade) : null, battery: d.batteryHealth,
    imei: d.imei, price: d.askingPrice != null ? fmt(d.askingPrice, b.currencySymbol) : null, udNo: d.docNo, warrantyDays: settings.warrantyDays,
  }, template), template);
  out.items = [{ key: `ud${d.serialId}`, qty: n, els: l.els }];
  out.warnings = l.warnings;
  return out;
}

const deviceName = (j: { brand: string | null; model: string | null; colour?: string | null; deviceType?: string | null }) => [j.brand, j.model].filter(Boolean).join(" ") + (j.colour ? ` - ${j.colour}` : "") || DEFAULT_ITEM_TYPES.find((t) => t.key === j.deviceType)?.label || "Item";

/**
 * A repair job's sticker — `qty` per device of its batch (`one` = just this job). Null when the job isn't there.
 * On the shop's own sticker layout when the branch has one (or `t` = "L12"), else on a label template. `origin` = where
 * the tracking QR points.
 */
export async function repairStickerLabels(session: Session, jobId: number, one: boolean, t: string | null, qty: number, origin: string) {
  const first = Number.isInteger(jobId) && jobId > 0 ? await getJob(session, jobId) : null;
  if (!first) return null;
  const ids = one ? [first.job.id] : await batchJobIds(session, first.job);
  const jobs = (await Promise.all(ids.map((x) => (x === first.job.id ? first : getJob(session, x))))).filter((x): x is NonNullable<typeof x> => !!x);
  const b = session.business!;
  const n = Math.min(Math.max(Math.floor(qty) || 1, 1), MAX_TAGS);
  const templates = await listLabelTemplates(session);
  const own = await layoutFor(session, "sticker", first.job.locationId, layoutIdOf(t));
  // a template (or "builtin") picked on the page wins over the branch's layout
  const layout = t && !layoutIdOf(t) ? null : own.layout;
  const data = { jobs, layout, layouts: own.layouts.map((l) => ({ id: l.id, name: l.name })), qty: n };
  if (layout) {
    const values = await jobLayoutValues(session, jobs, origin);
    return { template: layoutTemplate(layout), templates, items: jobs.map((j, i) => ({ key: `rj${j.job.id}`, qty: n, els: placeSticker(layout.design, values[i]!) })),
      warnings: [...new Set(values.flatMap((v) => layoutWarnings(layout.design, v)))], data } satisfies UseLabels<typeof data>;
  }
  const template = templateForUse(templates, labelUsesOf(b.settings).repairSticker, layoutIdOf(t) ? null : t);
  const out: UseLabels<typeof data> = { template, templates, items: [], warnings: [], data };
  if (!template) return out;
  // the business's own zone (the page and the label-printer action must print the same date)
  const tz = b.timeZone || displayTimeZone();
  const day = (v: Date | string) => new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: tz });
  const warnings = new Set<string>();
  for (const j of jobs) {
    const l = layoutContent(repairStickerContent({
      jobNo: j.job.jobNo, customer: j.customer?.name ?? null, mobile: j.job.isInternal ? null : j.customer?.mobile ?? null, device: deviceName(j.job),
      problem: j.job.problems.join(", ") || null, note: j.job.description?.replace(/\s+/g, " ").trim() || null, received: day(j.job.createdAt), promised: j.job.promisedAt ? day(j.job.promisedAt) : null, warranty: !!j.job.isWarranty,
    }), template);
    out.items.push({ key: `rj${j.job.id}`, qty: n, els: l.els });
    for (const w of l.warnings) warnings.add(w);
  }
  out.warnings = [...warnings];
  return out;
}
