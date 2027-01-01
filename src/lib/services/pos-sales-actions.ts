"use server";
import { z } from "zod";
import { action } from "@/lib/actions";
import { posSale, posSales } from "./pos-sales";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null);
/** The POS › SALES list, a page at a time (pos-sales.ts). */
export const posSalesPage = action({
  schema: z.object({
    locationId: z.coerce.number().int(), range: z.enum(["today", "yesterday", "dates", "all"]), pay: z.enum(["all", "paid", "due"]).default("all"), from: day, to: day, q: z.string().trim().max(60).default(""),
    methodId: z.coerce.number().int().nullable().default(null), before: z.object({ at: z.string().max(40), id: z.coerce.number().int() }).nullable().default(null),
  }),
  permission: "pos.access", run: (input, session) => posSales(session, input),
});
/** One bill, opened beside that list. */
export const posSaleDetail = action({ schema: z.object({ id: z.coerce.number().int() }), permission: "pos.access", run: ({ id }, session) => posSale(session, id) });
