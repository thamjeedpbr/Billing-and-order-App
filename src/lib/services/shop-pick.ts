import "server-only";
import { sql } from "drizzle-orm";
import { locations } from "@/lib/db/schema";

/**
 * Shops in a form's picker: one turned off in Super admin (docs/19 §14) says so and comes last, so it is never the shop a
 * new form starts with. It stays in the list because old records still name it; saving something new in it is refused
 * by the server (numbering.ts assertShopOn).
 */
export const SHOP_PICK = { id: locations.id, name: sql<string>`${locations.name} || case when ${locations.switchedOff} then ' (turned off)' else '' end` };
export const SHOP_ORDER = [locations.switchedOff, locations.id] as const;
