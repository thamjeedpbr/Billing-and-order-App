"use server";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { AppError } from "@/lib/errors";
import { getSession } from "@/lib/auth/session";
import {
  getKdsTickets,
  updateLineStatus,
  confirmLineQuantity,
  voidKitchenLines,
  bumpTicket,
  recallLastBumped,
} from "./kitchen";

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
  if (station.displayPin === pin.trim()) return { ok: true };
  return { ok: false, error: "Incorrect PIN" };
}

export async function getKdsDataAction(stationId: number) {
  const db = await getDb();
  const tickets = await getKdsTickets(db, stationId);
  return { ok: true, data: tickets };
}

export async function updateLineStatusAction(lineId: number, status: "preparing" | "ready" | "served", actor = "KDS") {
  const db = await getDb();
  const session = await getSession();
  const finalActor = session?.user ? `${session.user.firstName} ${session.user.lastName ?? ""}`.trim() : actor;

  await db.transaction(async (tx) => {
    await updateLineStatus(tx, [lineId], status, finalActor);
  });
  return { ok: true };
}

export async function bumpTicketAction(ticketId: number, actor = "KDS") {
  const db = await getDb();
  const session = await getSession();
  const finalActor = session?.user ? `${session.user.firstName} ${session.user.lastName ?? ""}`.trim() : actor;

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
  const session = await getSession();
  const finalActor = session?.user ? `${session.user.firstName} ${session.user.lastName ?? ""}`.trim() : opts.actor ?? "KDS";

  await db.transaction(async (tx) => {
    const [tl] = await tx.execute<{ business_id: number }>(sql`
      select kt.business_id from kitchen_ticket_lines ktl
      join kitchen_tickets kt on kt.id = ktl.ticket_id
      where ktl.id = ${opts.ticketLineId}
    `);
    const bid = tl?.business_id ?? session?.business?.id ?? 1;

    await confirmLineQuantity(tx, {
      ticketLineId: opts.ticketLineId,
      actualQty: opts.actualQty,
      actor: finalActor,
      reason: opts.reason,
      confirmedFrom: opts.confirmedFrom ?? "station",
      businessId: bid,
    });
  });
  return { ok: true };
}

export async function voidLineAction(lineId: number, reason: string, actor = "KDS") {
  const db = await getDb();
  const session = await getSession();
  const userId = session?.user?.id ?? 1;
  const bid = session?.business?.id ?? 1;

  await db.transaction(async (tx) => {
    await voidKitchenLines(tx, [lineId], reason, userId, bid);
  });
  return { ok: true };
}

export async function recallLastBumpedAction(stationId: number) {
  const db = await getDb();
  try {
    const id = await db.transaction(async (tx) => {
      return await recallLastBumped(tx, stationId);
    });
    return { ok: true, data: { ticketId: id } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
