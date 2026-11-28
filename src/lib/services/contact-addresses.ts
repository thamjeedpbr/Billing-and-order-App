import { and, asc, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/actions";
import type { Tx } from "./stock";
import type { ContactInput } from "@/lib/validation/contacts";

/**
 * A contact's own (staff) address rows, rewritten on every save. Kept out of the `"use server"` contacts file so it is
 * not callable from the browser (docs/05); tests/contact-pin.test.ts covers the map-pin rules.
 */
export async function saveAddresses(db: Tx, contactId: number, input: ContactInput) {
  // The map pin rides on the address row a rep's "set pin" wrote (lanes.setStopLocation). Read it before the rows go,
  // so a form that does not edit the pin (import, AI connector, an older client) keeps it instead of wiping it.
  const [kept] = await db.select({ latitude: s.contactAddresses.latitude, longitude: s.contactAddresses.longitude }).from(s.contactAddresses)
    .where(and(eq(s.contactAddresses.contactId, contactId), eq(s.contactAddresses.source, "staff"), sql`latitude is not null`))
    .orderBy(sql`is_default_billing desc`, asc(s.contactAddresses.id)).limit(1);
  const { latitude: lat, longitude: lng, ...b } = input.billing;
  const sent = lat !== undefined || lng !== undefined;
  if (sent && (lat == null) !== (lng == null)) throw new AppError("Give both a latitude and a longitude, or clear the map pin", "billing.latitude");
  const pin = sent
    ? { latitude: lat == null ? null : String(lat), longitude: lng == null ? null : String(lng) }
    : { latitude: kept?.latitude ?? null, longitude: kept?.longitude ?? null };
  const hasPin = pin.latitude != null;

  // only the form's own rows: addresses a customer saved in the shop front (source = online) stay as they are
  await db.delete(s.contactAddresses).where(and(eq(s.contactAddresses.contactId, contactId), eq(s.contactAddresses.source, "staff")));
  const hasB = Object.values(b).some((v) => v && v !== "Billing");
  const { sameAsBilling, latitude: _sLat, longitude: _sLng, ...sh } = input.shipping;
  const hasSh = !sameAsBilling && Object.values(sh).some((v) => v && v !== "Shipping");
  // The pin goes on the billing row; with no billing address it still needs a row to live on.
  if (hasB || (hasPin && !hasSh)) await db.insert(s.contactAddresses).values({ contactId, ...b, ...pin, label: "Billing", isDefaultBilling: true, isDefaultShipping: sameAsBilling });
  if (hasSh) await db.insert(s.contactAddresses).values({ contactId, ...sh, ...(hasB ? {} : pin), label: "Shipping", isDefaultShipping: true });
}

