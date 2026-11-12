"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import type { Tx } from "@/lib/services/stock";
import {
  cancelRentalTx, cancelSchema, collectSchema, collectTx, confirmRentalTx, extendSchema, extendTx, handOverSchema, handOverTx, quoteSchema, quoteTx,
  ratesSchema, restoreUnitTx, rotateTokenTx, saveRatesTx, saveRentalSchema, saveRentalTx, saveSettingsTx, settingsSchema, settleSchema, settleTx,
  takeBackSchema, takeBackTx,
} from "@/lib/services/rental";
import { listRentalsTx, searchRentableTx } from "@/lib/services/rental-queries";
import { waRentalEvent } from "@/lib/services/whatsapp";
import {
  addItemSchema, addItemTx, addonSchema, addRentalAddonTx, createHoldTx, holdSchema, interimBillTx, interimSchema, releaseHoldTx, removeAddonSchema, removeRentalAddonTx,
  rentalAddonSchema, saveAddonTx, swapCandidatesTx, swapSchema, swapUnitTx,
} from "@/lib/services/rental-extras";

/** Rental server actions (modules/rental.md): Zod → permission → the service's transaction function. */
const idSchema = z.object({ id: z.coerce.number().int() });
const tx = async <T>(fn: (t: Tx) => Promise<T>) => (await getDb()).transaction((t) => fn(t));
const touch = (id?: number) => { revalidatePath("/rentals"); if (id) revalidatePath(`/rentals/${id}`); };

export const createRental = action({
  schema: saveRentalSchema.extend({ id: z.null().default(null) }), permission: "rental.create",
  run: async (input, session) => {
    const r = await tx(async (t) => {
      const saved = await saveRentalTx(t, session, input);
      if (saved.status === "draft") await waRentalEvent(t, session.business!, saved.id, "rental_quote"); // WhatsApp auto-message (off by default)
      return saved;
    });
    touch(); return r;
  },
});
export const updateRental = action({
  schema: saveRentalSchema.extend({ id: z.coerce.number().int() }), permission: "rental.update",
  run: async (input, session) => { const r = await tx((t) => saveRentalTx(t, session, input)); touch(r.id); return r; },
});
/** Create + confirm in one go (the new-rental screen's Confirm). */
export const createAndConfirmRental = action({
  schema: saveRentalSchema, permission: "rental.confirm",
  run: async (input, session) => {
    if (!input.id && !can(session, "rental.create")) throw new ForbiddenError("rental.create");
    if (input.id && !can(session, "rental.update")) throw new ForbiddenError("rental.update");
    const r = await tx(async (t) => {
      const saved = await saveRentalTx(t, session, input);
      if (saved.status === "draft") await confirmRentalTx(t, session, saved.id);
      return saved;
    });
    touch(r.id); return r;
  },
});
/** Figures for the screen; the server prices, the screen only shows them. */
export const quoteRentalAction = action({
  schema: quoteSchema, permission: "rental.create",
  run: async (input, session) => tx((t) => quoteTx(t, session, input)),
});
export const searchRentable = action({
  schema: z.object({ q: z.string().default(""), locationId: z.coerce.number().int(), start: z.coerce.date(), end: z.coerce.date(), excludeRentalId: z.coerce.number().int().nullable().default(null) }),
  permission: "rental.create",
  run: async (input, session) => {
    if (!(input.end > input.start)) return [];
    return searchRentableTx(await getDb(), session, { q: input.q, locationId: input.locationId, start: input.start, end: input.end, excludeRentalId: input.excludeRentalId });
  },
});
export const confirmRental = action({ schema: idSchema, permission: "rental.confirm", run: async ({ id }, session) => { const r = await tx((t) => confirmRentalTx(t, session, id)); touch(id); return r; } });
export const handOverRental = action({ schema: handOverSchema, permission: "rental.handover", run: async (input, session) => { const r = await tx((t) => handOverTx(t, session, input)); touch(input.id); return r; } });
export const collectRentalMoney = action({ schema: collectSchema, permission: "rental.handover", run: async (input, session) => { const r = await tx((t) => collectTx(t, session, input)); touch(input.id); return r; } });
export const extendRental = action({ schema: extendSchema, permission: "rental.extend", run: async (input, session) => { const r = await tx((t) => extendTx(t, session, input)); touch(input.id); return r; } });

const ROLLBACK = new Error("preview");
/** The Extend modal's price preview: the real extend, rolled back. Availability problems come back as `problem`. */
export const previewExtend = action({
  schema: extendSchema, permission: "rental.extend",
  run: async (input, session) => {
    let out: { before: string; after: string; delta: string; problem: string | null } = { before: "0", after: "0", delta: "0", problem: null };
    try {
      await tx(async (t) => { const r = await extendTx(t, session, input, { preview: true }); out = { ...r, problem: null }; throw ROLLBACK; });
    } catch (e) {
      if (e !== ROLLBACK) { if (e instanceof AppError) out = { ...out, problem: e.message }; else throw e; }
    }
    return out;
  },
});
/** The Take back modal's preview (late fees from the solver): the real take back, rolled back. */
export const previewTakeBack = action({
  schema: takeBackSchema, permission: "rental.take_back",
  run: async (input, session) => {
    let out: { charges: string; items: Awaited<ReturnType<typeof takeBackTx>>["items"]; problem: string | null } = { charges: "0", items: [], problem: null };
    try {
      await tx(async (t) => { const r = await takeBackTx(t, session, input); out = { charges: r.charges, items: r.items, problem: null }; throw ROLLBACK; });
    } catch (e) {
      if (e !== ROLLBACK) { if (e instanceof AppError) out = { ...out, problem: e.message }; else throw e; }
    }
    return out;
  },
});
export const takeBackRental = action({ schema: takeBackSchema, permission: "rental.take_back", run: async (input, session) => { const r = await tx((t) => takeBackTx(t, session, input)); touch(input.id); return r; } });
export const settleRental = action({ schema: settleSchema, permission: "rental.bill", run: async (input, session) => { const r = await tx((t) => settleTx(t, session, input)); touch(input.id); revalidatePath("/sales"); return r; } });
export const cancelRental = action({ schema: cancelSchema, permission: "rental.cancel", run: async (input, session) => { const r = await tx((t) => cancelRentalTx(t, session, input)); touch(input.id); return r; } });
export const rotateRentalToken = action({ schema: idSchema, permission: "rental.update", run: async ({ id }, session) => { const r = await tx((t) => rotateTokenTx(t, session, id)); touch(id); return r; } });
export const saveRentalRates = action({ schema: ratesSchema, permission: "rental.rates.manage", run: async (input, session) => { const r = await tx((t) => saveRatesTx(t, session, input)); revalidatePath("/rentals/items"); return r; } });
export const restoreRentalUnit = action({ schema: idSchema, permission: "rental.rates.manage", run: async ({ id }, session) => { const r = await tx((t) => restoreUnitTx(t, session, id)); revalidatePath("/rentals/items"); return r; } });
export const saveRentalSettings = action({ schema: settingsSchema, permission: "rental.settings", run: async (input, session) => { const r = await tx((t) => saveSettingsTx(t, session, input)); revalidatePath("/", "layout"); return r; } });

// ── extras: swap, add-ons, extra items, holds, interim bills ──
export const swapRentalUnit = action({ schema: swapSchema, permission: "rental.swap", run: async (input, session) => { const r = await tx((t) => swapUnitTx(t, session, input)); touch(input.id); revalidatePath("/rentals/calendar"); return r; } });
export const swapCandidates = action({
  schema: z.object({ id: z.coerce.number().int(), bookingId: z.coerce.number().int() }), permission: "rental.swap",
  run: async (input, session) => swapCandidatesTx(await getDb(), session, input.id, input.bookingId),
});
export const addRentalAddon = action({
  schema: rentalAddonSchema, permission: "rental.update",
  run: async (input, session) => { const r = await tx((t) => addRentalAddonTx(t, session, input)); touch(input.id); return r; },
});
export const removeRentalAddon = action({ schema: removeAddonSchema, permission: "rental.update", run: async (input, session) => { const r = await tx((t) => removeRentalAddonTx(t, session, input)); touch(input.id); return r; } });
export const addRentalItem = action({ schema: addItemSchema, permission: "rental.update", run: async (input, session) => { const r = await tx((t) => addItemTx(t, session, input)); touch(input.id); return r; } });
export const saveRentalAddonDef = action({ schema: addonSchema, permission: "rental.addons.manage", run: async (input, session) => { const r = await tx((t) => saveAddonTx(t, session, input)); revalidatePath("/rentals/addons"); return r; } });
export const createRentalHold = action({ schema: holdSchema, permission: "rental.holds.manage", run: async (input, session) => { const r = await tx((t) => createHoldTx(t, session, input)); revalidatePath("/rentals/holds"); revalidatePath("/rentals/calendar"); return r; } });
export const releaseRentalHold = action({ schema: idSchema, permission: "rental.holds.manage", run: async ({ id }, session) => { const r = await tx((t) => releaseHoldTx(t, session, id)); revalidatePath("/rentals/holds"); revalidatePath("/rentals/calendar"); return r; } });
export const interimRentalBill = action({ schema: interimSchema, permission: "rental.bill", run: async (input, session) => { const r = await tx((t) => interimBillTx(t, session, input)); touch(input.id); revalidatePath("/sales"); return r; } });

/** Next page of the rentals list (InfiniteTable). */
export async function rentalsPage(params: { tab: string; q: string }, page: number) {
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const r = await listRentalsTx(await getDb(), session, { ...params, page });
  return { rows: r.rows, total: r.total };
}
