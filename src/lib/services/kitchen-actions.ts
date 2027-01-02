"use server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { actorName, can, getSession } from "@/lib/auth/session";
import { sign, verify } from "@/lib/auth/signing";
import { AppError } from "@/lib/errors";
import { liveTopic, notifyLocation } from "@/lib/live";
import { tenantScopeKey } from "@/lib/db/tenant";
import {
  BY_WEIGHT,
  getKdsTickets,
  updateLineStatus,
  confirmLineQuantity,
  voidKitchenLines,
  bumpTicket,
  recallLastBumped,
} from "./kitchen";
import { logEvent } from "@/lib/db/log";

/**
 * Cookie value proving this browser unlocked a station with its display PIN (kitchen-orders.md §4: device login, no user account).
 * HMAC with a server secret — it can't be computed offline; changing the PIN invalidates it.
 */
// prefixed with the business for those with their own database, where station ids repeat (lib/db/tenant.ts)
const pinToken = async (stationId: number, pin: string) => sign("kds-pin", `${await tenantScopeKey()}${stationId}:${pin}`);
const PIN_MAX_FAILS = 5, PIN_MAX_FAILS_STATION = 25, PIN_WINDOW_MIN = 15, PIN_LOCK_NS = 7341;

type Result<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };
/** KDS actions return errors instead of throwing (thrown messages are hidden in production builds). */
async function safely<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try { return { ok: true, data: await fn() }; }
  catch (e) { return { ok: false, error: e instanceof AppError ? e.message : "Something went wrong" }; }
}

/**
 * Who may act on a station's tickets: a signed-in user with `kitchen.kds.access` in the same business,
 * or a device that unlocked the station with its PIN. Throws otherwise — every KDS action goes through here.
 */
async function kdsGuard(stationId: number, opts?: { counter?: boolean }): Promise<{ businessId: number; locationId: number; actor: string; userId: number | null; session: Awaited<ReturnType<typeof getSession>> }> {
  const db = await getDb();
  const station = await db.query.kitchenStations.findFirst({ where: and(eq(s.kitchenStations.id, stationId), isNull(s.kitchenStations.deletedAt)) });
  if (!station) throw new AppError("Station not found");
  const session = await getSession();
  const inBusiness = session != null && session.business?.id === station.businessId;
  // The cashier confirming a weight at the counter holds kitchen.confirm_from_counter, not the station screen's key.
  // a user limited to some locations acts only on stations of those locations (can() checks location.access_all / user_locations)
  const at = { locationId: station.locationId };
  if (session && inBusiness && (can(session, "kitchen.kds.access", at) || (opts?.counter && can(session, "kitchen.confirm_from_counter", at)))) {
    return { businessId: station.businessId, locationId: station.locationId, actor: actorName(session), userId: session.user.id, session };
  }
  if (station.displayPin) {
    // Module gate for the device path too (can() covers signed-in users).
    const [b] = await db.execute<{ on: boolean }>(sql`select coalesce((enabled_modules->>'kitchen')::boolean, false) as "on" from businesses where id = ${station.businessId}`);
    if (!b?.on) throw new AppError("The kitchen module is switched off for this business");
    const jar = await cookies();
    if (await verify("kds-pin", `${await tenantScopeKey()}${stationId}:${station.displayPin}`, jar.get(`kds_${stationId}`)?.value)) return { businessId: station.businessId, locationId: station.locationId, actor: `KDS ${station.code ?? station.name}`, userId: null, session: null };
  }
  throw new AppError("Not allowed: sign in with a kitchen user or unlock the station with its PIN");
}

/** Station of a ticket line / ticket — so line-level actions can be guarded by station. */
async function stationOfLine(lineId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ station_id: number }>(sql`select station_id from kitchen_ticket_lines where id = ${lineId}`);
  if (!r) throw new AppError("This item is no longer on the station");
  return Number(r.station_id);
}
async function stationOfTicket(ticketId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ station_id: number }>(sql`select station_id from kitchen_tickets where id = ${ticketId}`);
  if (!r) throw new AppError("This order is no longer on the station");
  return Number(r.station_id);
}

export async function verifyStationPinAction(stationId: number, pin: string) {
  const db = await getDb();
  const station = await db.query.kitchenStations.findFirst({
    where: and(eq(s.kitchenStations.id, stationId), isNull(s.kitchenStations.deletedAt)),
  });
  if (!station) return { ok: false, error: "Station not found" };
  if (!station.displayPin) return { ok: true };
  // Attempts are counted under a per-station lock, so a parallel burst can't slip past the limit. A device (IP) gets
  // PIN_MAX_FAILS tries; the station as a whole a larger cap, so one bad actor can't lock the real kitchen out cheaply.
  const ip = (await headers()).get("cf-connecting-ip") ?? (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const verdict = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${PIN_LOCK_NS}, ${stationId})`);
    // tries are counted in security_attempts (main database, docs/29 §3); older ones are cleared as we go
    await tx.execute(sql`delete from security_attempts where business_id = ${station.businessId} and entity = 'kitchen_station' and entity_id = ${stationId} and created_at < now() - interval '1 day'`);
    const [f] = await tx.execute<{ mine: number; total: number }>(sql`select count(*) filter (where ip = ${ip})::int as mine, count(*)::int as total from security_attempts
      where business_id = ${station.businessId} and entity = 'kitchen_station' and entity_id = ${stationId}
        and created_at > now() - make_interval(mins => ${PIN_WINDOW_MIN})`);
    if (Number(f?.mine ?? 0) >= PIN_MAX_FAILS || Number(f?.total ?? 0) >= PIN_MAX_FAILS_STATION) return "locked" as const;
    if (await verify("kds-pin-try", station.displayPin!, await sign("kds-pin-try", String(pin ?? "").trim()))) return "ok" as const; // constant-time compare
    await tx.insert(s.securityAttempts).values({ businessId: station.businessId, entity: "kitchen_station", entityId: stationId, ip });
    await logEvent(tx, { businessId: station.businessId, userId: null, entity: "kitchen_station", entityId: stationId, action: "pin_failed", changes: { ip } });
    return "wrong" as const;
  });
  if (verdict === "locked") return { ok: false, error: `Too many wrong PINs — try again in ${PIN_WINDOW_MIN} minutes` };
  if (verdict === "wrong") return { ok: false, error: "Incorrect PIN" };
  const jar = await cookies();
  jar.set(`kds_${stationId}`, await pinToken(stationId, station.displayPin), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 16 });
  return { ok: true };
}

/** Tickets for the station plus the live-update topic (handed out only after the guard passes). */
export async function getKdsDataAction(stationId: number) {
  let g;
  try { g = await kdsGuard(stationId); } catch (e) { return { ok: false as const, error: e instanceof AppError ? e.message : "Not allowed", data: [] as Awaited<ReturnType<typeof getKdsTickets>>, topic: null }; }
  const db = await getDb();
  const [tickets, topic] = await Promise.all([getKdsTickets(db, stationId), liveTopic(g.locationId)]);
  return { ok: true, data: tickets, topic };
}

/** Actor shown in the kitchen log: the signed-in user, or the device plus the name the cutter typed. */
const actorOf = (g: { userId: number | null; actor: string }, typed?: string) =>
  g.userId || !typed || typed === "KDS" ? g.actor : `${g.actor} · ${typed.slice(0, 40)}`;

export async function updateLineStatusAction(lineId: number, status: "preparing" | "ready", actor = "KDS") {
  return safely(async () => {
    // 'served' only happens through Done (bumpTicket) — a directly served line would leave the screen with no way to recall it.
    if (!["preparing", "ready"].includes(status)) throw new AppError("Invalid status");
    const g = await kdsGuard(await stationOfLine(lineId));
    const db = await getDb();
    await db.transaction((tx) => updateLineStatus(tx, [lineId], status, actorOf(g, actor)));
    await notifyLocation(g.locationId);
  });
}

export async function bumpTicketAction(ticketId: number, actor = "KDS") {
  return safely(async () => {
    const g = await kdsGuard(await stationOfTicket(ticketId));
    const db = await getDb();
    await db.transaction((tx) => bumpTicket(tx, ticketId, actorOf(g, actor)));
    await notifyLocation(g.locationId);
  });
}

export async function confirmLineQtyAction(opts: {
  ticketLineId: number;
  actualQty: string;
  reason?: string;
  actor?: string;
  confirmedFrom?: "station" | "counter";
}) {
  return safely(async () => {
    const g = await kdsGuard(await stationOfLine(opts.ticketLineId), { counter: opts.confirmedFrom === "counter" });
    // "Counter" confirmation is a signed-in cashier's right; a PIN device is always the station.
    const fromCounter = opts.confirmedFrom === "counter" && g.session != null && can(g.session, "kitchen.confirm_from_counter");
    if (opts.confirmedFrom === "counter" && !fromCounter) throw new AppError("You need permission: kitchen.confirm_from_counter");
    const db = await getDb();
    await db.transaction((tx) => confirmLineQuantity(tx, {
      ticketLineId: opts.ticketLineId,
      actualQty: String(opts.actualQty ?? ""),
      actor: actorOf(g, opts.actor),
      reason: opts.reason?.slice(0, 200),
      confirmedFrom: fromCounter ? "counter" : "station",
      thenStatus: fromCounter ? "ready" : "preparing",
      businessId: g.businessId,
      allowOutsideTolerance: g.session != null && can(g.session, "kitchen.confirm_outside_tolerance"),
    }));
    await notifyLocation(g.locationId);
  });
}

/**
 * The open kitchen items of one order, for the counter to weigh (Simple POS ORDERS → Weigh): a kitchen with only a
 * printer has no screen to confirm on, so the cashier types the weight the cutter wrote on the slip. Needs
 * kitchen.confirm_from_counter (or kitchen.kds.access) in the order's business.
 */
export async function getOrderKitchenLinesAction(documentId: number) {
  const session = await getSession();
  if (!session?.business || !(can(session, "kitchen.confirm_from_counter") || can(session, "kitchen.kds.access"))) return { ok: false as const, error: "Not allowed", lines: [] };
  const db = await getDb();
  const rows = await db.execute<{
    id: number; quantity: string; ordered: string; confirmed_qty: string | null; status: string; product_name: string; variation_name: string;
    unit_name: string; rate: string; kitchen_note: string | null; qty_editable_in_kitchen: boolean; station_name: string; has_display: boolean; locked: boolean;
  }>(sql`
    select ktl.id, dl.quantity, coalesce(dl.ordered_quantity, dl.quantity) as ordered, ktl.confirmed_qty, ktl.status,
           p.name as product_name, v.name as variation_name, coalesce(u.short_name, '') as unit_name, (dl.line_total / nullif(dl.quantity, 0))::text as rate, dl.kitchen_note,
           (p.qty_editable_in_kitchen or ${BY_WEIGHT}) as qty_editable_in_kitchen, ks.name as station_name, ks.has_display,
           (d.status in ('invoiced', 'partially_invoiced') or (d.type = 'sale' and d.status = 'final')) as locked
    from kitchen_ticket_lines ktl
    join kitchen_tickets kt on kt.id = ktl.ticket_id
    join kitchen_stations ks on ks.id = kt.station_id
    join documents d on d.id = kt.document_id
    join document_lines dl on dl.id = ktl.document_line_id
    join products p on p.id = dl.product_id
    join variations v on v.id = dl.variation_id
    left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
    where kt.document_id = ${documentId} and kt.business_id = ${session.business.id}
      and kt.status in ('sent', 'preparing', 'ready') and ktl.status not in ('voided', 'moved')
    order by ktl.id asc`);
  return {
    ok: true as const,
    lines: rows.map((l) => ({
      id: Number(l.id),
      name: l.variation_name && l.variation_name !== "DEFAULT" ? `${l.product_name} - ${l.variation_name}` : l.product_name,
      /** what the customer asked for */
      ordered: l.ordered,
      /** the order line's current quantity (the confirmed weight once weighed) */
      quantity: l.quantity,
      confirmedQty: l.confirmed_qty,
      status: l.status,
      unit: l.unit_name,
      /** what one unit costs on this order, after its own discount */
      rate: l.rate,
      note: l.kitchen_note,
      qtyEditable: l.qty_editable_in_kitchen,
      station: l.station_name,
      hasDisplay: l.has_display,
      /** already billed: the weight can only be confirmed as it is */
      locked: l.locked,
    })),
  };
}

export async function voidLineAction(lineId: number, reason: string) {
  return safely(async () => {
    const g = await kdsGuard(await stationOfLine(lineId));
    const session = await getSession();
    if (!session || session.business?.id !== g.businessId || !can(session, "kitchen.kds.void")) throw new AppError("Cancelling needs a signed-in user with kitchen.kds.void");
    const db = await getDb();
    await db.transaction((tx) => voidKitchenLines(tx, [lineId], String(reason ?? "").slice(0, 200) || "Cancelled", session.user.id, g.businessId));
    await notifyLocation(g.locationId);
  });
}

export async function recallLastBumpedAction(stationId: number) {
  const db = await getDb();
  try {
    const g = await kdsGuard(stationId);
    const id = await db.transaction((tx) => recallLastBumped(tx, stationId));
    await notifyLocation(g.locationId);
    return { ok: true, data: { ticketId: id } };
  } catch (e) {
    return { ok: false, error: e instanceof AppError ? e.message : "Something went wrong" };
  }
}

// ---- Bluetooth printers (kitchen-orders.md §3): the tablet or PC a printer is paired with prints its tickets ----

const btClaim = z.object({ printerIds: z.array(z.coerce.number().int().positive()).max(20), stationId: z.coerce.number().int().positive().nullable().default(null) });
const btAck = z.object({ jobId: z.coerce.number().int().positive(), ok: z.boolean(), error: z.string().max(500).nullable().default(null), stationId: z.coerce.number().int().positive().nullable().default(null) });

/**
 * Who is printing: anyone signed in to the business on this device (printing is what a counter or kitchen device
 * does — still allowed when read-only), or a station screen unlocked with its PIN — then only its own location's jobs.
 */
async function printingDevice(stationId: number | null): Promise<{ businessId: number; locationId: number | null }> {
  const session = await getSession();
  if (session?.business) return { businessId: session.business.id, locationId: null };
  if (stationId) { const g = await kdsGuard(stationId); return { businessId: g.businessId, locationId: g.locationId }; }
  throw new AppError("Sign in to print");
}

/** The queued tickets of the Bluetooth printers this device holds, as printer-ready bytes (base64). */
export async function claimBluetoothPrintsAction(input: { printerIds: number[]; stationId?: number | null }) {
  return safely(async () => {
    const v = btClaim.parse(input);
    if (!v.printerIds.length) return [];
    const who = await printingDevice(v.stationId);
    const { claimBluetoothJobs } = await import("./print");
    const { jobBytes } = await import("@/lib/print/bytes");
    const jobs = await claimBluetoothJobs((await getDb()) as never, who, v.printerIds);
    return jobs.map((j) => ({ id: j.id, printerId: j.printer.id, printer: j.printer.name, data: Buffer.from(jobBytes(j)).toString("base64") }));
  });
}

/** What happened to a ticket this device sent to its Bluetooth printer. A failure is tried again (5 tries in all). */
export async function ackBluetoothPrintAction(input: { jobId: number; ok: boolean; error?: string | null; stationId?: number | null }) {
  return safely(async () => {
    const v = btAck.parse(input);
    const who = await printingDevice(v.stationId);
    const { ackJob } = await import("./print");
    if (!(await ackJob((await getDb()) as never, who, v.jobId, v.ok, v.error ?? undefined))) throw new AppError("That ticket isn't waiting for this device");
    return undefined;
  });
}
