"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError, sessionAction } from "@/lib/actions";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import type { Tx } from "@/lib/services/stock";
import {
  adjustRentalTx, adjustSchema, cancelOptionsTx, cancelRentalTx, cancelSchema, collectSchema, collectTx, confirmRentalTx, confirmSchema, deleteDraftRentalTx, lockRental, extendSchema, extendTx, handOverSchema, handOverTx, quoteSchema, quoteTx,
  ratesSchema, restoreUnitTx, rotateTokenTx, saveRatesTx, saveRentalSchema, saveRentalTx, saveSettingsTx, settingsSchema, settleSchema, settleTx,
  takeBackSchema, takeBackTx,
} from "@/lib/services/rental";
import { listRentalsTx, searchRentableTx, type RentalFilters } from "@/lib/services/rental-queries";
import { confirmPreviewTx, contactIdSchema, detailsSchema, refundRentalTx, refundSchema, saveContactIdTx, setRentalDetailsTx } from "@/lib/services/rental-desk";
import { editRentalBill, editRentalBillSchema, previewRentalBillEdit } from "@/lib/services/rental-bill-edit";
import { waRentalEvent } from "@/lib/services/whatsapp";
import {
  addItemSchema, addItemTx, addonSchema, addRentalAddonTx, createHoldTx, holdSchema, interimBillTx, interimSchema, releaseHoldTx, removeAddonSchema, removeRentalAddonTx,
  rentalAddonSchema, saveAddonTx, swapCandidatesTx, swapImpactForBookingTx, swapSchema, swapUnitTx,
} from "@/lib/services/rental-extras";

const CONTACT_ID_KEYS = ["contact.customer.update", "contact.supplier.update", "rental.update", "rental.confirm", "rental.handover"];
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
/** Confirm a quote; `units` = the units staff picked for the lines that had none (else the first free one). */
export const confirmRental = action({ schema: confirmSchema, permission: "rental.confirm", run: async ({ id, units }, session) => { const r = await tx((t) => confirmRentalTx(t, session, id, units)); touch(id); return r; } });
/** The Confirm picker: the units that will be assigned to the lines with none, and the free ones to choose from. */
export const confirmPreview = action({ schema: idSchema, permission: "rental.confirm", run: async ({ id }, session) => confirmPreviewTx(await getDb(), session, id) });
export const handOverRental = action({ schema: handOverSchema, permission: "rental.handover", run: async (input, session) => { const r = await tx((t) => handOverTx(t, session, input)); touch(input.id); return r; } });
export const collectRentalMoney = action({ schema: collectSchema, permission: "rental.handover", run: async (input, session) => { const r = await tx((t) => collectTx(t, session, input)); touch(input.id); return r; } });
export const extendRental = action({ schema: extendSchema, permission: "rental.extend", run: async (input, session) => { const r = await tx((t) => extendTx(t, session, input)); touch(input.id); return r; } });

const ROLLBACK = new Error("preview");
type ExtendPreview = { before: string; after: string; delta: string; problem: string | null };
/**
 * The Extend modal's price preview: the real extend, rolled back — once per way of charging the extra time (the
 * cheapest re-quote of the whole period, and the same tier repeated), so staff can pick. Availability problems come
 * back as `problem`. The top-level figures are the mode asked for.
 */
export const previewExtend = action({
  schema: extendSchema, permission: "rental.extend",
  run: async (input, session) => {
    const one = async (mode: "requote" | "same_tier") => {
      let out: ExtendPreview = { before: "0", after: "0", delta: "0", problem: null };
      try {
        await tx(async (t) => { const r = await extendTx(t, session, { ...input, mode }, { preview: true }); out = { before: r.before, after: r.after, delta: r.delta, problem: null }; throw ROLLBACK; });
      } catch (e) {
        if (e !== ROLLBACK) { if (e instanceof AppError) out = { ...out, problem: e.message }; else throw e; }
      }
      return out;
    };
    const requote = await one("requote"), sameTier = await one("same_tier");
    return { ...(input.mode === "same_tier" ? sameTier : requote), options: { requote, sameTier } };
  },
});
/** Change the discount and / or insurance (also after hand over); discount needs rental.discount or rental.edit_price. */
export const adjustRental = action({ schema: adjustSchema, permission: "rental.update", run: async (input, session) => { const r = await tx((t) => adjustRentalTx(t, session, input)); touch(input.id); return r; } });
/** The Take back modal's preview (late fees from the solver): the real take back, rolled back. */
export const previewTakeBack = action({
  schema: takeBackSchema, permission: "rental.take_back",
  run: async (input, session) => {
    let out: { charges: string; items: Awaited<ReturnType<typeof takeBackTx>>["items"]; total: string | null; problem: string | null } = { charges: "0", items: [], total: null, problem: null };
    try {
      await tx(async (t) => { const r = await takeBackTx(t, session, input); out = { charges: r.charges, items: r.items, total: r.billTotal, problem: null }; throw ROLLBACK; });
    } catch (e) {
      if (e !== ROLLBACK) { if (e instanceof AppError) out = { ...out, problem: e.message }; else throw e; }
    }
    return out;
  },
});
export const takeBackRental = action({ schema: takeBackSchema, permission: "rental.take_back", run: async (input, session) => { const r = await tx((t) => takeBackTx(t, session, input)); touch(input.id); return r; } });
export const settleRental = action({ schema: settleSchema, permission: "rental.bill", run: async (input, session) => { const r = await tx((t) => settleTx(t, session, input)); touch(input.id); revalidatePath("/sales"); return r; } });
/** What each cancel choice would charge (fee / time used / full) — nothing is written. */
export const cancelOptions = action({
  schema: idSchema, permission: "rental.cancel",
  run: async ({ id }, session) => tx(async (t) => { const o = await cancelOptionsTx(t, session, await lockRental(t, session, id)); return { started: o.started, fee: o.fee, full: o.full, used: o.used, usedLines: o.usedLines.map((l) => ({ id: l.id, name: l.name, label: l.label, rent: l.rent })) }; }),
});
/** Delete a quote (a draft with no bill and no money). */
export const deleteDraftRental = action({ schema: idSchema, permission: "rental.delete", run: async ({ id }, session) => { const r = await tx((t) => deleteDraftRentalTx(t, session, id)); touch(); return r; } });
/** Give back what the customer is owed (deposit and / or unused advance), in cash or to their wallet. */
export const refundRental = action({ schema: refundSchema, permission: "rental.refund", run: async (input, session) => { const r = await tx((t) => refundRentalTx(t, session, input)); touch(input.id); revalidatePath("/contacts"); return r; } });
/** The commission agent and this rental's own insurance terms, after it was made. */
export const setRentalDetails = action({ schema: detailsSchema, permission: "rental.update", run: async (input, session) => { const r = await tx((t) => setRentalDetailsTx(t, session, input)); touch(input.id); return r; } });
/** The customer's ID on their contact (type, number, verified by / at) — from the contact page or a rental. */
export const saveContactId = sessionAction({
  schema: contactIdSchema,
  run: async (input, session) => {
    // whoever may edit contacts, or the rental staff who check the ID at the counter
    if (!CONTACT_ID_KEYS.some((k) => can(session, k))) throw new ForbiddenError("contact.customer.update");
    const r = await tx((t) => saveContactIdTx(t, session, input)); revalidatePath(`/contacts/${input.contactId}`); revalidatePath("/rentals"); return r;
  },
});
export const swapImpact = action({
  schema: z.object({ id: z.coerce.number().int(), bookingId: z.coerce.number().int() }), permission: "rental.swap",
  run: async (input, session) => swapImpactForBookingTx(await getDb(), session, input.id, input.bookingId),
});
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
export async function rentalsPage(params: { tab: string; q: string; filters?: RentalFilters }, page: number) {
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const r = await listRentalsTx(await getDb(), session, { ...params, page });
  return { rows: r.rows, total: r.total };
}
/** Edit bill on a billed rental: what it would come to, then the change itself (the edit limits of any billed invoice). */
export const previewRentalBillEditAction = action({ schema: editRentalBillSchema, permission: "sale.update", run: (input, session) => tx((t) => previewRentalBillEdit(t, session, input)) });
export const editRentalBillAction = action({
  schema: editRentalBillSchema, permission: "sale.update",
  run: async (input, session) => { const r = await tx((t) => editRentalBill(t, session, input)); touch(input.id); revalidatePath("/sales"); revalidatePath(`/sales/${r.billId}`); return r; },
});
