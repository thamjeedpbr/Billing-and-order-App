"use server";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { can, getSession } from "@/lib/auth/session";
import {
  getKdsTickets,
  updateLineStatus,
  confirmLineQuantity,
  voidKitchenLines,
  bumpTicket,
  recallLastBumped,
} from "./kitchen";

/** Cookie value proving this browser unlocked a station with its display PIN (kitchen-orders.md §4: device login, no user account). */
async function pinToken(stationId: number, pin: string) {
  const bytes = new TextEncoder().encode(`kds:${stationId}:${pin}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Who may act on a station's tickets: a signed-in user with `kitchen.kds.access` in the same business,
 * or a device that unlocked the station with its PIN. Throws otherwise — every KDS action goes through here.
 */
async function kdsGuard(stationId: number): Promise<{ businessId: number; actor: string; userId: number | null }> {
  const db = await getDb();
  const station = await db.query.kitchenStations.findFirst({ where: and(eq(s.kitchenStations.id, stationId), isNull(s.kitchenStations.deletedAt)) });
  if (!station) throw new Error("Station not found");
  const session = await getSession();
  if (session && session.business?.id === station.businessId && can(session, "kitchen.kds.access")) {
    return { businessId: station.businessId, actor: `${session.user.firstName} ${session.user.lastName ?? ""}`.trim(), userId: session.user.id };
  }
  if (station.displayPin) {
    const jar = await cookies();
    if (jar.get(`kds_${stationId}`)?.value === await pinToken(stationId, station.displayPin)) return { businessId: station.businessId, actor: `KDS ${station.code ?? station.name}`, userId: null };
  }
  throw new Error("Not allowed: sign in with a kitchen user or unlock the station with its PIN");
}

/** Station of a ticket line / ticket — so line-level actions can be guarded by station. */
async function stationOfLine(lineId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ station_id: number }>(sql`select station_id from kitchen_ticket_lines where id = ${lineId}`);
  if (!r) throw new Error("Ticket line not found");
  return Number(r.station_id);
}
async function stationOfTicket(ticketId: number) {
  const db = await getDb();
  const [r] = await db.execute<{ station_id: number }>(sql`select station_id from kitchen_tickets where id = ${ticketId}`);
  if (!r) throw new Error("Ticket not found");
  return Number(r.station_id);
}

export async function getStationInfo(stationId: number) {
  const db = await getDb();
  const station = await db.query.kitchenStations.findFirst({
    where: and(eq(s.kitchenStations.id, stationId), isNull(s.kitchenStations.deletedAt)),
  });
  if (!station) return null;
  return {
    id: station.id,
    name: station.name,
    code: station.code,
    color: station.color,
    hasDisplay: station.hasDisplay,
    requiresPin: Boolean(station.displayPin),
    escalationMinutes: station.escalationMinutes ?? [10, 20],
  };
}

export async function verifyStationPinAction(stationId: number, pin: string) {
  const db = await getDb();
  const station = await db.query.kitchenStations.findFirst({
    where: and(eq(s.kitchenStations.id, stationId), isNull(s.kitchenStations.deletedAt)),
  });
  if (!station) return { ok: false, error: "Station not found" };
  if (!station.displayPin) return { ok: true };
  if (station.displayPin !== pin.trim()) return { ok: false, error: "Incorrect PIN" };
  const jar = await cookies();
  jar.set(`kds_${stationId}`, await pinToken(stationId, station.displayPin), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 16 });
  return { ok: true };
}

export async function getKdsDataAction(stationId: number) {
  try { await kdsGuard(stationId); } catch (e) { return { ok: false as const, error: e instanceof Error ? e.message : "Not allowed", data: [] as Awaited<ReturnType<typeof getKdsTickets>> }; }
  const db = await getDb();
  const tickets = await getKdsTickets(db, stationId);
  return { ok: true, data: tickets };
}

export async function updateLineStatusAction(lineId: number, status: "preparing" | "ready" | "served", actor = "KDS") {
  const db = await getDb();
  const g = await kdsGuard(await stationOfLine(lineId));
  const finalActor = g.userId ? g.actor : actor === "KDS" ? g.actor : actor;

  await db.transaction(async (tx) => {
    await updateLineStatus(tx, [lineId], status, finalActor);
  });
  return { ok: true };
}

export async function bumpTicketAction(ticketId: number, actor = "KDS") {
  const db = await getDb();
  const g = await kdsGuard(await stationOfTicket(ticketId));
  const finalActor = g.userId ? g.actor : actor === "KDS" ? g.actor : actor;

  await db.transaction(async (tx) => {
    await bumpTicket(tx, ticketId, finalActor);
  });
  return { ok: true };
}

export async function confirmLineQtyAction(opts: {
  ticketLineId: number;
  actualQty: string;
  reason?: string;
  actor?: string;
  confirmedFrom?: "station" | "counter";
}) {
  const db = await getDb();
  const g = await kdsGuard(await stationOfLine(opts.ticketLineId));
  const finalActor = g.userId ? g.actor : opts.actor ?? g.actor;

  await db.transaction(async (tx) => {
    const bid = g.businessId;

    await confirmLineQuantity(tx, {
      ticketLineId: opts.ticketLineId,
      actualQty: opts.actualQty,
      actor: finalActor,
      reason: opts.reason,
      confirmedFrom: opts.confirmedFrom ?? "station",
      thenStatus: (opts.confirmedFrom ?? "station") === "counter" ? "ready" : "preparing",
      businessId: bid,
    });
  });
  return { ok: true };
}

export async function voidLineAction(lineId: number, reason: string) {
  const db = await getDb();
  const g = await kdsGuard(await stationOfLine(lineId));
  const session = await getSession();
  if (!session || !can(session, "kitchen.kds.void")) throw new Error("Voiding needs a signed-in user with kitchen.kds.void");
  const userId = g.userId ?? session.user.id;

  await db.transaction(async (tx) => {
    await voidKitchenLines(tx, [lineId], reason, userId);
  });
  return { ok: true };
}

export async function recallLastBumpedAction(stationId: number) {
  const db = await getDb();
  try {
    await kdsGuard(stationId);
    const id = await db.transaction(async (tx) => {
      return await recallLastBumped(tx, stationId);
    });
    return { ok: true, data: { ticketId: id } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
