import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Tx } from "./stock";
import { AppError } from "@/lib/errors";
import { nextNumber } from "./numbering";

const D = (v: string | number | Decimal | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();

export async function resolveStation(tx: Tx, opts: {
  productId: number; categoryId: number | null; overrideStationId: number | null;
  orderStationId: number | null; userId: number; locationId: number; businessId: number;
}): Promise<number> {
  if (opts.overrideStationId) return opts.overrideStationId;
  if (opts.orderStationId) return opts.orderStationId;

  const [p] = await tx.execute<{ station_id: number | null }>(
    sql`select processing_station_id as station_id from products where id = ${opts.productId}`
  );
  if (p?.station_id) return p.station_id;

  if (opts.categoryId) {
    const [c] = await tx.execute<{ station_id: number | null }>(
      sql`select processing_station_id as station_id from categories where id = ${opts.categoryId}`
    );
    if (c?.station_id) return c.station_id;
  }

  const [u] = await tx.execute<{ station_id: number | null }>(
    sql`select default_station_id as station_id from users where id = ${opts.userId}`
  );
  if (u?.station_id) return u.station_id;

  const [loc] = await tx.execute<{ station_id: number | null }>(
    sql`select default_station_id as station_id from locations where id = ${opts.locationId}`
  );
  if (loc?.station_id) return loc.station_id;

  const stations = await tx.execute<{ id: number }>(sql`
    select ks.id from kitchen_stations ks
    where ks.location_id = ${opts.locationId} and ks.is_active = true and ks.deleted_at is null
    order by (select count(*) from kitchen_tickets kt where kt.station_id = ks.id and kt.status in ('sent','preparing','ready')) asc, ks.sort_order asc, ks.id asc
    limit 1
  `);
  if (stations[0]) return stations[0].id;

  const [existing] = await tx.execute<{ id: number }>(sql`
    select id from kitchen_stations
    where business_id = ${opts.businessId} and location_id = ${opts.locationId} and deleted_at is null
    limit 1
  `);
  if (existing) {
    await tx.execute(sql`update kitchen_stations set is_active = true where id = ${existing.id}`);
    return existing.id;
  }

  const [created] = await tx.execute<{ id: number }>(sql`
    insert into kitchen_stations (business_id, location_id, name, code, color, has_display, is_active)
    values (${opts.businessId}, ${opts.locationId}, 'Main Kitchen', 'K1', '#f59e0b', true, true)
    on conflict (business_id, location_id, name) where deleted_at is null
    do update set is_active = true
    returning id
  `);
  return created?.id ?? 1;
}

export async function nextToken(tx: Tx, businessId: number, locationId: number): Promise<string> {
  return await nextNumber(tx as never, { businessId, locationId, docType: 'token' });
}

export function resolvePromisedAt(locationSettings: Record<string, unknown>, lines: Array<{ preparationTimeMinutes: number | null }>): Date {
  let maxPrep = 0;
  for (const l of lines) {
    if (l.preparationTimeMinutes && l.preparationTimeMinutes > maxPrep) {
      maxPrep = l.preparationTimeMinutes;
    }
  }
  const kitchen = locationSettings?.kitchen as Record<string, unknown> | undefined;
  const defaultPrep = Number(kitchen?.default_ready_minutes ?? 10);
  const minutesToAdd = Math.max(defaultPrep, maxPrep);
  const at = new Date();
  at.setMinutes(at.getMinutes() + minutesToAdd);
  return at;
}

type KitchenLine = { id: number; product_id: number; category_id: number | null; quantity: string };

export async function sendToKitchen(tx: Tx, documentId: number, businessId: number, locationId: number, userId: number): Promise<{ ticketIds: number[] }> {
  // Find kitchen lines not yet sent (no kitchen_ticket_lines row exists for them yet)
  const lines = await tx.execute<KitchenLine>(sql`
    select dl.id, dl.product_id, p.category_id, dl.quantity
    from document_lines dl
    join products p on p.id = dl.product_id
    where dl.document_id = ${documentId} and dl.is_kitchen_item = true
      and not exists (select 1 from kitchen_ticket_lines ktl where ktl.document_line_id = dl.id)
  `);

  if (!lines.length) return { ticketIds: [] };

  const doc = await tx.execute<{ station_id: number | null }>(sql`select station_id from documents where id = ${documentId}`);
  const orderStationId = doc[0]?.station_id ?? null;

  // Get the next ticket number for this document
  const [maxTicket] = await tx.execute<{ max_no: number | null }>(sql`
    select max(ticket_no) as max_no from kitchen_tickets where document_id = ${documentId}
  `);
  let ticketSeq = (maxTicket?.max_no ?? 0) + 1;
  const kind = ticketSeq === 1 ? 'new' : 'added';

  const ticketIds: number[] = [];
  const byStation = new Map<number, KitchenLine[]>();

  for (const l of lines) {
    const stationId = await resolveStation(tx, {
      productId: l.product_id, categoryId: l.category_id, overrideStationId: null,
      orderStationId, userId, locationId, businessId
    });
    const arr = byStation.get(stationId) ?? [];
    arr.push(l);
    byStation.set(stationId, arr);
  }

  for (const [stationId, stLines] of byStation.entries()) {
    const [ticket] = await tx.execute<{ id: number }>(sql`
      insert into kitchen_tickets (business_id, location_id, document_id, station_id, ticket_no, kind, status, created_at, created_by)
      values (${businessId}, ${locationId}, ${documentId}, ${stationId}, ${ticketSeq++}, ${kind}, 'sent', now(), ${userId})
      returning id
    `);
    ticketIds.push(ticket!.id);

    for (const l of stLines) {
      await tx.execute(sql`
        insert into kitchen_ticket_lines (ticket_id, document_line_id, station_id, status, quantity)
        values (${ticket!.id}, ${l.id}, ${stationId}, 'sent', ${l.quantity})
      `);

      // Store the ordered quantity on the document line if not yet set
      await tx.execute(sql`
        update document_lines set ordered_quantity = coalesce(ordered_quantity, quantity)
        where id = ${l.id}
      `);
    }

    await tx.execute(sql`
      insert into kitchen_events (ticket_id, event, actor, at)
      values (${ticket!.id}, 'sent', ${userId.toString()}, now())
    `);
  }

  await rollUpKitchenStatus(tx, documentId);
  return { ticketIds };
}

export async function updateLineStatus(tx: Tx, lineIds: number[], status: 'preparing' | 'ready' | 'served', actor: string): Promise<void> {
  if (!lineIds.length) return;

  const lines = await tx.execute<{ id: number; status: string; ticket_id: number; document_line_id: number }>(sql`
    select tl.id, tl.status, tl.ticket_id, tl.document_line_id
    from kitchen_ticket_lines tl
    where tl.id in ${lineIds}
  `);

  const validFrom: Record<string, string[]> = {
    preparing: ['sent'],
    ready: ['sent', 'preparing'],
    served: ['ready'],
  };

  const docIds = new Set<number>();
  const ticketIds = new Set<number>();

  for (const l of lines) {
    if (l.status === 'voided' || l.status === 'moved') continue;
    if (!validFrom[status]?.includes(l.status)) continue;

    const tsCol = status === 'preparing' ? 'preparing_at' : status === 'ready' ? 'ready_at' : 'served_at';
    await tx.execute(sql.raw(`update kitchen_ticket_lines set status = '${status}', ${tsCol} = now() where id = ${l.id}`));

    await tx.execute(sql`
      insert into kitchen_events (line_id, event, actor, at)
      values (${l.document_line_id}, ${status}, ${actor}, now())
    `);

    ticketIds.add(l.ticket_id);

    // Get the document_id from the ticket
    const [t] = await tx.execute<{ document_id: number }>(sql`select document_id from kitchen_tickets where id = ${l.ticket_id}`);
    if (t) docIds.add(t.document_id);
  }

  for (const tId of ticketIds) await rollUpTicketStatus(tx, tId);
  for (const dId of docIds) await rollUpKitchenStatus(tx, dId);
}

/** Ticket status = summary of its live lines (voided/moved lines don't count). */
export async function rollUpTicketStatus(tx: Tx, ticketId: number): Promise<void> {
  await tx.execute(sql`
    update kitchen_tickets
    set status = coalesce(
      (select case
        when bool_and(status in ('served','voided')) then 'served'
        when bool_and(status in ('ready','served','voided')) then 'ready'
        when bool_or(status = 'preparing') then 'preparing'
        else 'sent' end
      from kitchen_ticket_lines where ticket_id = ${ticketId} and status not in ('voided','moved')),
      status
    )
    where id = ${ticketId} and bumped_at is null
  `);
}

/** Billed = the customer already has an invoice for this document; kitchen may no longer change its lines. */
const isBilled = (status: string, type: string) => status === 'invoiced' || status === 'partially_invoiced' || (type === 'sale' && status === 'final');

/**
 * Re-total an unbilled order after kitchen changed line quantities (confirmed weight / cancelled item):
 * subtotal, tax + breakup, % discount, round-off (business POS setting) and payment status — same maths as computeTotals.
 */
export async function recomputeOrderTotals(tx: Tx, documentId: number): Promise<void> {
  await tx.execute(sql`
    update documents d
    set subtotal = coalesce((select sum(line_total::numeric) from document_lines where document_id = d.id), 0),
        tax_amount = coalesce((select sum(quantity::numeric * unit_tax::numeric) from document_lines where document_id = d.id), 0),
        tax_breakup = coalesce((
          select jsonb_agg(jsonb_build_object('component', q.component, 'rate', q.rate, 'amount', q.amount::text))
          from (select c->'component' as component, c->'rate' as rate, round(sum((c->>'amount')::numeric), 4) as amount
                from document_lines dl, jsonb_array_elements(dl.tax_breakup) c
                where dl.document_id = d.id group by 1, 2) q), '[]'::jsonb),
        updated_at = now()
    where d.id = ${documentId}
  `);
  await tx.execute(sql`
    update documents d
    set discount_amount = case when d.discount_type = 'percentage' then round(d.subtotal::numeric * d.discount_value::numeric / 100, 4) else d.discount_amount end
    where d.id = ${documentId}
  `);
  await tx.execute(sql`
    with t as (
      select d.id,
             d.subtotal::numeric - d.discount_amount::numeric + d.shipping_charges::numeric + d.delivery_charge::numeric + d.packing_charge::numeric
               + coalesce((select sum((v->>'amount')::numeric) from jsonb_array_elements(d.other_charges) v), 0) as raw,
             coalesce((select (b.settings->'pos'->>'round_to_whole') = 'true' from businesses b where b.id = d.business_id), false) as whole
      from documents d where d.id = ${documentId}
    )
    update documents d
    set grand_total = case when t.whole then round(t.raw, 0) else round(t.raw, 2) end,
        round_off = case when t.whole then round(t.raw, 0) else round(t.raw, 2) end - t.raw
    from t where d.id = t.id
  `);
  await tx.execute(sql`
    update documents d
    set payment_status = case when d.paid_total::numeric >= d.grand_total::numeric - 0.005 and d.grand_total::numeric > 0 then 'paid'
                              when d.paid_total::numeric > 0 then 'partial' else 'due' end
    where d.id = ${documentId}
  `);
}

export async function confirmLineQuantity(tx: Tx, opts: {
  ticketLineId: number; actualQty: string; actor: string; reason?: string;
  confirmedFrom: 'station' | 'counter'; businessId: number;
  /** station flow: weight confirmed → 'preparing' (cutting), then Complete → 'ready'; counter confirm goes straight to 'ready'. */
  thenStatus?: 'preparing' | 'ready';
  /** signed-in user holding kitchen.confirm_outside_tolerance */
  allowOutsideTolerance?: boolean;
}): Promise<void> {
  const [t] = await tx.execute<{ ticket_id: number; document_line_id: number; document_id: number; order_status: string; order_type: string; ordered: string; current: string; editable: boolean; tolerance: string | null; product: string }>(sql`
    select tl.ticket_id, tl.document_line_id, kt.document_id, d.status as order_status, d.type as order_type,
           coalesce(dl.ordered_quantity, dl.quantity) as ordered, dl.quantity as current,
           p.qty_editable_in_kitchen as editable, p.kitchen_qty_tolerance_percent as tolerance, p.name as product
    from kitchen_ticket_lines tl
    join kitchen_tickets kt on kt.id = tl.ticket_id
    join documents d on d.id = kt.document_id
    join document_lines dl on dl.id = tl.document_line_id
    join products p on p.id = dl.product_id
    where tl.id = ${opts.ticketLineId} and kt.business_id = ${opts.businessId}
      and tl.status not in ('voided','moved','served')
  `);
  if (!t) throw new AppError("This item is no longer open on the station");

  let actual: Decimal;
  try { actual = D(opts.actualQty); } catch { throw new AppError("Enter a valid weight"); }
  if (!actual.isFinite() || actual.lte(0)) throw new AppError("Weight must be more than zero — cancel the item instead");
  const qty = s4(actual);
  const ordered = D(t.ordered);

  if (isBilled(t.order_status, t.order_type) && !D(qty).eq(D(t.current))) {
    throw new AppError(`Already billed for ${D(t.current).toString()} — the weight can't be changed now. Confirm as is, or ask the counter to cancel and rebill.`);
  }
  if (!t.editable && !D(qty).eq(D(t.current))) throw new AppError(`${t.product}: quantity can't be changed in the kitchen`);
  if (t.tolerance != null && ordered.gt(0) && !opts.allowOutsideTolerance) {
    const diffPct = D(qty).minus(ordered).abs().div(ordered).mul(100);
    if (diffPct.gt(D(t.tolerance))) throw new AppError(`${t.product}: ${qty} is more than ${D(t.tolerance).toString()}% away from the ordered ${ordered.toString()} — a supervisor must confirm it`);
  }

  await tx.execute(sql`
    update kitchen_ticket_lines
    set confirmed_qty = ${qty}, confirmed_by = ${opts.actor}, confirmed_at = now(),
        confirm_reason = ${opts.reason ?? null}, confirmed_from = ${opts.confirmedFrom},
        status = ${opts.thenStatus ?? 'preparing'},
        preparing_at = coalesce(preparing_at, now()),
        ready_at = case when ${opts.thenStatus ?? 'preparing'} = 'ready' then now() else ready_at end
    where id = ${opts.ticketLineId}
  `);

  await tx.execute(sql`
    insert into kitchen_events (line_id, event, reason, actor, at)
    values (${t.document_line_id}, 'qty_confirmed', ${opts.reason ?? null}, ${opts.actor}, now())
  `);

  if (!isBilled(t.order_status, t.order_type)) {
    // Re-price the order line at the actual qty: total and the per-component tax amounts scale with the quantity.
    await tx.execute(sql`
      update document_lines
      set tax_breakup = coalesce((select jsonb_agg(jsonb_set(c, '{amount}', to_jsonb(round((c->>'amount')::numeric / nullif(quantity::numeric, 0) * ${qty}::numeric, 4)::text)))
                                  from jsonb_array_elements(tax_breakup) c), '[]'::jsonb),
          quantity = ${qty},
          line_total = ${qty}::numeric * unit_price_inc::numeric
      where id = ${t.document_line_id}
    `);
    await recomputeOrderTotals(tx, t.document_id);
  }
  await rollUpTicketStatus(tx, t.ticket_id);
  await rollUpKitchenStatus(tx, t.document_id);
}

/** Mark ticket lines voided (events + ticket roll-up). Returns the affected document ids. Document lines are untouched. */
async function voidTicketLines(tx: Tx, lines: Array<{ id: number; document_line_id: number; ticket_id: number }>, reason: string, userId: number): Promise<Set<number>> {
  const docIds = new Set<number>();
  for (const l of lines) {
    await tx.execute(sql`
      update kitchen_ticket_lines set status = 'voided', voided_at = now(), void_reason = ${reason}
      where id = ${l.id}
    `);
    await tx.execute(sql`
      insert into kitchen_events (line_id, event, reason, actor, at)
      values (${l.document_line_id}, 'voided', ${reason}, ${userId.toString()}, now())
    `);
    await rollUpTicketStatus(tx, l.ticket_id);
    // Nothing left to prepare on this ticket → it leaves the station screen by itself.
    await tx.execute(sql`update kitchen_tickets set status = 'served', bumped_at = now(), bumped_by = 'auto: all items cancelled'
      where id = ${l.ticket_id} and bumped_at is null and not exists (select 1 from kitchen_ticket_lines where ticket_id = ${l.ticket_id} and status not in ('voided','moved'))`);
    const [t] = await tx.execute<{ document_id: number }>(sql`select document_id from kitchen_tickets where id = ${l.ticket_id}`);
    if (t) docIds.add(t.document_id);
  }
  return docIds;
}

/** Cancel single items from the station / counter. Only for unbilled orders: the order line is zeroed so it is not billed. */
export async function voidKitchenLines(tx: Tx, lineIds: number[], reason: string, userId: number, businessId: number): Promise<void> {
  if (!lineIds.length) return;
  const lines = await tx.execute<{ id: number; document_line_id: number; ticket_id: number; order_status: string; order_type: string }>(sql`
    select tl.id, tl.document_line_id, tl.ticket_id, d.status as order_status, d.type as order_type
    from kitchen_ticket_lines tl
    join kitchen_tickets kt on kt.id = tl.ticket_id
    join documents d on d.id = kt.document_id
    where tl.id in ${lineIds} and kt.business_id = ${businessId} and tl.status not in ('voided','moved','served')
    for update of tl
  `);
  if (lines.some((l) => isBilled(l.order_status, l.order_type))) {
    throw new AppError("This order is already paid — the counter must cancel the bill (with refund) instead of cancelling the item here");
  }
  const docIds = await voidTicketLines(tx, [...lines], reason, userId);
  for (const l of lines) {
    // The cancelled item must not be billed: zero the order line so the counter's total drops (kitchen-orders.md §4b step 3).
    await tx.execute(sql`update document_lines set quantity = 0, line_total = 0, tax_breakup = '[]'::jsonb, kitchen_note = coalesce(kitchen_note || ' · ', '') || 'CANCELLED: ' || ${reason} where id = ${l.document_line_id}`);
  }
  for (const d of docIds) { await recomputeOrderTotals(tx, d); await rollUpKitchenStatus(tx, d); }
}

/** Whole order / sale cancelled: take every open item off the stations, keep the document lines as history. */
export async function voidOrderTickets(tx: Tx, documentId: number, reason: string, userId: number): Promise<void> {
  const lines = await tx.execute<{ id: number; document_line_id: number; ticket_id: number }>(sql`
    select tl.id, tl.document_line_id, tl.ticket_id
    from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id
    where kt.document_id = ${documentId} and tl.status not in ('voided','moved','served')
  `);
  await voidTicketLines(tx, [...lines], reason, userId);
  await tx.execute(sql`update kitchen_tickets set status = 'voided' where document_id = ${documentId} and status <> 'served'`);
  await tx.execute(sql`update documents set kitchen_status = 'voided', updated_at = now() where id = ${documentId}`);
}

/**
 * Counter override ("Complete order" before the station pressed Done): every open item is marked handed over at its
 * current quantity and the tickets leave the station screens. Logged as a kitchen event.
 */
export async function forceCompleteKitchen(tx: Tx, documentId: number, actor: string): Promise<void> {
  const open = await tx.execute<{ id: number; document_line_id: number }>(sql`
    select tl.id, tl.document_line_id from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id
    where kt.document_id = ${documentId} and tl.status in ('sent','preparing','ready') for update of tl
  `);
  if (!open.length) return;
  await tx.execute(sql`
    update kitchen_ticket_lines
    set status = 'served', preparing_at = coalesce(preparing_at, now()), ready_at = coalesce(ready_at, now()), served_at = now(),
        confirmed_qty = coalesce(confirmed_qty, quantity), confirmed_by = coalesce(confirmed_by, ${actor}), confirmed_at = coalesce(confirmed_at, now())
    where id in ${open.map((l) => l.id)}
  `);
  for (const l of open) {
    await tx.execute(sql`insert into kitchen_events (line_id, event, reason, actor, at) values (${l.document_line_id}, 'served', 'completed at counter', ${actor}, now())`);
  }
  await tx.execute(sql`update kitchen_tickets set status = 'served', bumped_at = coalesce(bumped_at, now()), bumped_by = coalesce(bumped_by, ${`counter: ${actor}`})
    where document_id = ${documentId} and status in ('sent','preparing','ready')`);
  await rollUpKitchenStatus(tx, documentId);
}

/** Done on the KDS: only once every live item is ready (or already handed over). */
export async function bumpTicket(tx: Tx, ticketId: number, actor: string): Promise<void> {
  const lines = await tx.execute<{ id: number; status: string }>(sql`
    select id, status from kitchen_ticket_lines where ticket_id = ${ticketId} and status not in ('voided', 'moved', 'served') for update
  `);
  if (lines.some((l) => l.status !== 'ready')) throw new AppError("Finish every item on this order first");
  if (lines.length) await updateLineStatus(tx, lines.map(l => l.id), 'served', actor);

  // Bumped = cleared from the station screen; the ticket leaves the KDS query (status served) and can be recalled.
  await tx.execute(sql`update kitchen_tickets set status = 'served', bumped_at = now(), bumped_by = ${actor} where id = ${ticketId}`);
}

export async function reassignStation(tx: Tx, ticketLineIds: number[], toStationId: number, actor: string, reason?: string): Promise<void> {
  if (!ticketLineIds.length) return;

  const [srcTicket] = await tx.execute<{ id: number; business_id: number; location_id: number; document_id: number }>(sql`
    select kt.id, kt.business_id, kt.location_id, kt.document_id from kitchen_tickets kt
    where kt.id = (select ticket_id from kitchen_ticket_lines where id = ${ticketLineIds[0]} limit 1)
  `);
  if (!srcTicket) return;

  const [maxTicket] = await tx.execute<{ max_no: number | null }>(sql`
    select max(ticket_no) as max_no from kitchen_tickets where document_id = ${srcTicket.document_id}
  `);
  const nextNo = (maxTicket?.max_no ?? 0) + 1;

  const [newTicket] = await tx.execute<{ id: number }>(sql`
    insert into kitchen_tickets (business_id, location_id, document_id, station_id, ticket_no, kind, moved_from_ticket_id, status, created_at)
    values (${srcTicket.business_id}, ${srcTicket.location_id}, ${srcTicket.document_id}, ${toStationId}, ${nextNo}, 'moved', ${srcTicket.id}, 'sent', now())
    returning id
  `);

  for (const tlId of ticketLineIds) {
    const [srcLine] = await tx.execute<{ document_line_id: number; quantity: string }>(sql`
      select document_line_id, quantity from kitchen_ticket_lines where id = ${tlId}
    `);
    if (!srcLine) continue;

    const [newTl] = await tx.execute<{ id: number }>(sql`
      insert into kitchen_ticket_lines (ticket_id, document_line_id, station_id, status, quantity)
      values (${newTicket!.id}, ${srcLine.document_line_id}, ${toStationId}, 'sent', ${srcLine.quantity})
      returning id
    `);

    await tx.execute(sql`
      update kitchen_ticket_lines set status = 'moved', moved_to_ticket_line_id = ${newTl!.id}
      where id = ${tlId}
    `);

    await tx.execute(sql`
      insert into kitchen_events (line_id, event, reason, actor, at)
      values (${srcLine.document_line_id}, 'moved', ${reason ?? null}, ${actor}, now())
    `);
  }
}

export async function rollUpKitchenStatus(tx: Tx, documentId: number): Promise<string> {
  const res = await tx.execute<{ min_status: string | null }>(sql`
    select case
      when bool_or(ktl.status = 'sent') then 'sent'
      when bool_or(ktl.status = 'preparing') then 'preparing'
      when bool_or(ktl.status = 'ready') then 'ready'
      when bool_and(ktl.status = 'served') then 'served'
      else null
    end as min_status
    from kitchen_ticket_lines ktl
    join kitchen_tickets kt on kt.id = ktl.ticket_id
    where kt.document_id = ${documentId} and ktl.status not in ('voided', 'moved')
  `);

  const st = res[0]?.min_status ?? null;
  await tx.execute(sql`update documents set kitchen_status = ${st}, updated_at = now() where id = ${documentId}`);
  // kitchen-orders.md §4b step 5: every line ready/served → the sales order itself becomes 'ready' (billable);
  // an added ticket (sent/preparing) puts a ready order back to 'confirmed'.
  if (st === 'ready' || st === 'served') await tx.execute(sql`update documents set status = 'ready' where id = ${documentId} and type = 'sales_order' and status = 'confirmed'`);
  else if (st === 'sent' || st === 'preparing') await tx.execute(sql`update documents set status = 'confirmed' where id = ${documentId} and type = 'sales_order' and status = 'ready'`);
  return st ?? 'none';
}

export async function checkAllReady(tx: Tx, documentId: number): Promise<boolean> {
  const st = await rollUpKitchenStatus(tx, documentId);
  return st === 'ready' || st === 'served';
}

export async function getKdsTickets(tx: Tx, stationId: number) {
  const tickets = await tx.execute<{
    id: number;
    ticket_no: number;
    kind: string;
    status: string;
    created_at: string;
    bumped_at: string | null;
    fire_at: string | null;
    document_id: number;
    token_no: string | null;
    order_type: string | null;
    doc_notes: string | null;
    order_status: string;
    doc_type: string;
    customer_name: string | null;
  }>(sql`
    select 
      kt.id, kt.ticket_no, kt.kind, kt.status, kt.created_at::text, kt.bumped_at::text, kt.fire_at::text,
      d.id as document_id, d.token_no, d.order_type, d.notes as doc_notes, d.status as order_status, d.type as doc_type,
      c.display_name as customer_name
    from kitchen_tickets kt
    join documents d on d.id = kt.document_id
    left join contacts c on c.id = d.contact_id
    where kt.station_id = ${stationId}
      and kt.status in ('sent', 'preparing', 'ready')
    order by 
      case when kt.kind = 'void' then 0 when kt.status = 'ready' then 1 else 2 end,
      kt.created_at asc
  `);

  if (!tickets.length) return [];

  const ticketIds = tickets.map((t) => t.id);

  type KdsLineRow = {
    id: number;
    ticket_id: number;
    document_line_id: number;
    quantity: string;
    confirmed_qty: string | null;
    status: string;
    product_name: string;
    variation_name: string;
    unit_name: string;
    kitchen_note: string | null;
    qty_editable_in_kitchen: boolean;
    kitchen_qty_tolerance_percent: string | null;
    preparation_time_minutes: number | null;
  };

  const lines = await tx.execute<KdsLineRow>(sql`
    select 
      ktl.id, ktl.ticket_id, ktl.document_line_id, ktl.quantity, ktl.confirmed_qty, ktl.status,
      p.name as product_name, v.name as variation_name, coalesce(u.short_name, '') as unit_name,
      dl.kitchen_note, p.qty_editable_in_kitchen, p.kitchen_qty_tolerance_percent, p.preparation_time_minutes
    from kitchen_ticket_lines ktl
    join document_lines dl on dl.id = ktl.document_line_id
    join products p on p.id = dl.product_id
    join variations v on v.id = dl.variation_id
    left join units u on u.id = dl.unit_id
    where ktl.ticket_id in ${ticketIds}
      and ktl.status not in ('voided', 'moved')
    order by ktl.id asc
  `);

  const linesByTicket = new Map<number, KdsLineRow[]>();
  for (const l of lines) {
    const arr = linesByTicket.get(l.ticket_id) ?? [];
    arr.push(l);
    linesByTicket.set(l.ticket_id, arr);
  }

  return tickets.map((t) => ({
    id: t.id,
    ticketNo: t.ticket_no,
    kind: t.kind,
    status: t.status,
    createdAt: t.created_at,
    fireAt: t.fire_at,
    tokenNo: t.token_no,
    orderType: t.order_type,
    notes: t.doc_notes,
    customerName: t.customer_name,
    orderStatus: t.order_status,
    paid: t.order_status === 'invoiced' || t.order_status === 'partially_invoiced' || (t.doc_type === 'sale' && t.order_status === 'final'), // billed already → weights locked
    lines: (linesByTicket.get(t.id) ?? []).map((l) => ({
      id: l.id,
      documentLineId: l.document_line_id,
      quantity: l.quantity,
      confirmedQty: l.confirmed_qty,
      status: l.status,
      productName: l.product_name,
      variationName: l.variation_name !== 'DEFAULT' ? l.variation_name : null,
      unit: l.unit_name,
      kitchenNote: l.kitchen_note,
      qtyEditable: l.qty_editable_in_kitchen,
      tolerancePct: l.kitchen_qty_tolerance_percent ? Number(l.kitchen_qty_tolerance_percent) : 20,
      prepMinutes: l.preparation_time_minutes,
    })),
  }));
}

export async function recallLastBumped(tx: Tx, stationId: number) {
  const [last] = await tx.execute<{ id: number }>(sql`
    select id from kitchen_tickets
    where station_id = ${stationId} and status = 'served' and bumped_at is not null
    order by bumped_at desc
    limit 1
  `);
  if (!last) throw new AppError("No recently bumped tickets to recall");

  await tx.execute(sql`
    update kitchen_tickets
    set status = 'ready', bumped_at = null
    where id = ${last.id}
  `);

  await tx.execute(sql`
    update kitchen_ticket_lines
    set status = 'ready'
    where ticket_id = ${last.id} and status = 'served'
  `);

  const [t] = await tx.execute<{ document_id: number }>(sql`select document_id from kitchen_tickets where id = ${last.id}`);
  if (t) await rollUpKitchenStatus(tx, t.document_id);
  return last.id;
}
