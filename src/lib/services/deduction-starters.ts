"use server";
import { revalidatePath } from "next/cache";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { DEDUCTION_METHODS, DEDUCTION_ROUNDING } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { logPlatform } from "@/lib/db/log";
import { countryByCode } from "@/lib/countries";
import { STARTER_BASE_RE } from "@/lib/deduction-presets";
import { checkFigures } from "./deductions";

/**
 * docs/32 §7.6 — Super admin › Payroll rules: the standard deduction rules each country's businesses start with
 * (PF, ESI, GOSI …). Saved here, a business picks them up on its first visit to HR settings › Deduction rules or with
 * "Load … rules again". Retiring one stops new loads; businesses that have it keep their copy.
 */

const pct = z.coerce.number({ message: "Enter a percent" }).min(0, "0 or more").max(100, "At most 100");
const amt = z.coerce.number({ message: "Enter an amount" }).min(0, "0 or more").max(1e12);
const optAmt = z.preprocess((v) => (v === "" || v == null ? null : v), amt.nullable().default(null));
const txt = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().default(null));
const condition = z.discriminatedUnion("field", [
  z.object({ field: z.enum(["nationality", "employment_type"]), op: z.enum(["is", "is_not"]), value: z.array(z.string().trim().min(1).max(40)).min(1, "Pick at least one") }),
  z.object({ field: z.literal("gross"), op: z.enum(["lte", "gte"]), value: amt }),
  z.object({ field: z.literal("months"), op: z.literal("in"), value: z.array(z.number().int().min(1).max(12)).min(1, "Pick at least one month") }),
]);

const starterSchema = z.object({
  id: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable().default(null)),
  countryCode: z.string({ message: "Pick a country" }).trim().toUpperCase().refine((c) => !!countryByCode(c), "Pick a country"),
  key: z.string({ message: "Give it a key" }).trim().toLowerCase().regex(/^[a-z0-9_]{2,40}$/, "Letters, digits and _ only (e.g. in_lwf)"),
  name: z.string({ message: "Name it" }).trim().min(1, "Name it").max(80),
  shortName: txt(16),
  baseParts: z.array(z.string().trim().regex(STARTER_BASE_RE, "Pick what it is worked out on")).max(20),
  method: z.enum(DEDUCTION_METHODS),
  employeePct: pct.default(0), employerPct: pct.default(0), employeeFixed: amt.default(0), employerFixed: amt.default(0),
  slabs: z.array(z.object({ from: amt, to: optAmt, amount: amt })).max(30).default([]),
  baseMin: optAmt, baseMax: optAmt,
  rounding: z.enum(DEDUCTION_ROUNDING),
  conditions: z.array(condition).max(10).default([]),
  payableName: z.string({ message: "Name the account it is owed on" }).trim().min(1, "Name the account it is owed on").max(80),
  employerHeadName: txt(80),
  dueDay: z.coerce.number().int().min(1, "1 – 31").max(31, "1 – 31").default(15),
  onWhenLoaded: z.boolean().default(true),
});

const pages = () => revalidatePath("/admin/payroll-rules");

/** Every starter rule, by country (read). */
export async function listStarterRules() {
  await requireSuperAdmin();
  const db = await getControlDb();
  return db.select().from(s.deductionStarterRules).orderBy(asc(s.deductionStarterRules.countryCode), asc(s.deductionStarterRules.sortOrder), asc(s.deductionStarterRules.id));
}

export const saveStarterRule = superAction({
  schema: starterSchema,
  run: async ({ id, ...input }, session) => {
    if (input.method !== "fixed" && !input.baseParts.length) throw new AppError("Pick what it is worked out on", "baseParts");
    checkFigures(input);
    if (input.method === "fixed") input.baseParts = [];
    const pays = input.method === "percent" ? input.employerPct > 0 : input.employerFixed > 0;
    const db = await getControlDb();
    const r = await db.transaction(async (tx) => {
      const values = {
        countryCode: input.countryCode, name: input.name, shortName: input.shortName, baseParts: input.baseParts, method: input.method,
        employeePct: String(input.employeePct), employerPct: String(input.employerPct), employeeFixed: String(input.employeeFixed), employerFixed: String(input.employerFixed),
        slabs: input.method === "slab" ? input.slabs : [], baseMin: input.method === "percent" && input.baseMin != null ? String(input.baseMin) : null,
        baseMax: input.method === "percent" && input.baseMax != null ? String(input.baseMax) : null, rounding: input.rounding, conditions: input.conditions,
        payableName: input.payableName, employerHeadName: pays ? input.employerHeadName ?? `${input.shortName ?? input.name} — business share` : null,
        dueDay: input.dueDay, onWhenLoaded: input.onWhenLoaded,
      };
      if (id) {
        const [old] = await tx.select().from(s.deductionStarterRules).where(eq(s.deductionStarterRules.id, id));
        if (!old) throw new AppError("That rule is gone — reload the page");
        // the key is how businesses' copies find it again: it never changes
        await tx.update(s.deductionStarterRules).set({ ...values, updatedAt: new Date() }).where(eq(s.deductionStarterRules.id, id));
        await logPlatform(tx, { businessId: 0, userId: session.user.id, entity: "deduction_starter_rule", entityId: id, action: "updated", changes: { key: old.key, ...values } });
        return { id };
      }
      const [dup] = await tx.select({ id: s.deductionStarterRules.id }).from(s.deductionStarterRules).where(eq(s.deductionStarterRules.key, input.key));
      if (dup) throw new AppError("Another rule has that key", "key");
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${s.deductionStarterRules.sortOrder}), -1)` }).from(s.deductionStarterRules)
        .where(eq(s.deductionStarterRules.countryCode, input.countryCode));
      const [row] = await tx.insert(s.deductionStarterRules).values({ ...values, key: input.key, sortOrder: Number(last?.n ?? -1) + 1 }).returning({ id: s.deductionStarterRules.id });
      await logPlatform(tx, { businessId: 0, userId: session.user.id, entity: "deduction_starter_rule", entityId: row!.id, action: "created", changes: { key: input.key, ...values } });
      return { id: row!.id };
    });
    pages();
    return r;
  },
});

export const setStarterRuleActive = superAction({
  schema: z.object({ id: z.coerce.number().int().positive(), active: z.boolean() }),
  run: async ({ id, active }, session) => {
    const db = await getControlDb();
    await db.transaction(async (tx) => {
      const [row] = await tx.update(s.deductionStarterRules).set({ isActive: active, updatedAt: new Date() })
        .where(and(eq(s.deductionStarterRules.id, id), ne(s.deductionStarterRules.isActive, active))).returning({ key: s.deductionStarterRules.key });
      if (!row) throw new AppError("Nothing to change — reload the page");
      await logPlatform(tx, { businessId: 0, userId: session.user.id, entity: "deduction_starter_rule", entityId: id, action: active ? "restored" : "retired", changes: { key: row.key } });
    });
    pages();
    return { ok: true };
  },
});
