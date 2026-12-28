"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import * as B from "@/lib/services/brand-models";
import type { Tx } from "@/lib/services/stock";

/** Brands and models (Products › Brands, and "+ Add new…" on a repair job): Zod → permission → services/brand-models.ts. */
async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  const db = await getDb(); const r = await db.transaction((t) => fn(t));
  revalidatePath("/products/brands");
  return r;
}
const permission = "product.brands.manage";
export const addBrandAction = action({ schema: B.addBrandSchema, permission, run: (input, session) => tx((t) => B.addBrand(t, session, input)) });
export const addModelAction = action({ schema: B.addModelSchema, permission, run: (input, session) => tx((t) => B.addModel(t, session, input)) });
export const renameModelAction = action({ schema: B.renameModelSchema, permission, run: (input, session) => tx((t) => B.renameModel(t, session, input)) });
export const deleteModelAction = action({ schema: B.deleteModelSchema, permission, run: (input, session) => tx((t) => B.deleteModel(t, session, input)) });
