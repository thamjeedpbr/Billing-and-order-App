import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";

/**
 * What the station screen page (/kds/[stationId]) needs before anyone is let in. Server-side only — not a server
 * action: an export of a "use server" module can be called by any browser, and this would then list every business's
 * stations by id. The page decides who may see it (a signed-in kitchen user of the station's location, or the PIN).
 */
export async function getStationInfo(stationId: number) {
  const db = await getDb();
  const station = await db.query.kitchenStations.findFirst({
    where: and(eq(s.kitchenStations.id, stationId), isNull(s.kitchenStations.deletedAt)),
  });
  if (!station) return null;
  const [b] = await db.select({ tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, station.businessId));
  // a Bluetooth kitchen printer is printed by the device it is paired with — often this station's own tablet
  const [pr] = station.printerId ? await db.select({ id: s.printers.id, name: s.printers.name, connection: s.printers.connection }).from(s.printers)
    .where(and(eq(s.printers.id, station.printerId), eq(s.printers.businessId, station.businessId), eq(s.printers.isActive, true))) : [];
  return {
    id: station.id,
    businessId: station.businessId,
    locationId: station.locationId,
    name: station.name,
    code: station.code,
    color: station.color,
    hasDisplay: station.hasDisplay,
    requiresPin: Boolean(station.displayPin),
    escalationMinutes: station.escalationMinutes ?? [10, 20],
    /** the business's time zone: order times on the screen are shown in it */
    timeZone: b?.tz ?? null,
    bluetoothPrinter: pr?.connection === "bluetooth" ? { id: pr.id, name: pr.name } : null,
  };
}
