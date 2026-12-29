"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import * as R from "@/lib/services/repair-layouts";

/** Settings › Repair › Print layouts (modules/repair.md §Print layouts): Zod → permission → services/repair-layouts.ts. */
const id = z.object({ id: z.coerce.number().int().positive() });
const permission = "repair.settings";
const fresh = () => revalidatePath("/settings/repair/layouts", "layout");

export const createRepairLayoutAction = action({
  schema: R.createLayoutSchema, permission,
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => R.createRepairLayout(t, session, input)); fresh(); return r; },
});
export const saveRepairLayoutAction = action({
  schema: R.saveLayoutSchema, permission,
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => R.saveRepairLayout(t, session, input)); fresh(); return r; },
});
export const deleteRepairLayoutAction = action({
  schema: id, permission,
  run: async (input, session) => { await (await getDb()).transaction((t) => R.deleteRepairLayout(t, session, input.id)); fresh(); return { ok: true }; },
});
export const saveLayoutChoiceAction = action({
  schema: R.layoutChoiceSchema, permission,
  run: async (input, session) => { await (await getDb()).transaction((t) => R.saveLayoutChoice(t, session, input)); fresh(); return { ok: true }; },
});
/** An earlier save's arrangement, for the editor to load. */
export const layoutVersionAction = action({
  schema: id.extend({ versionId: z.coerce.number().int().positive() }), permission,
  run: async (input, session) => R.layoutVersionDesign(session, input.id, input.versionId),
});
