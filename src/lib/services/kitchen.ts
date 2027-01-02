import { dayStartOf } from "@/lib/dates";
import { sql } from "drizzle-orm";
import { queueKot } from "./print";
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
  // Station ids come from the client / product setup: only an active station of this business at this location counts —
  // anything else (another tenant's station, another branch's) falls through to the next rule.
  const usable = async (id: number | null | undefined) => {
    if (!id) return null;
    const [r] = await tx.execute<{ id: number }>(sql`select id from kitchen_stations where id = ${id} and business_id = ${opts.businessId} and location_id = ${opts.locationId} and is_active = true and deleted_at is null`);
    return r ? Number(r.id) : null;
  };
  const chosen = (await usable(opts.overrideStationId)) ?? (await usable(opts.orderStationId));
  if (chosen) return chosen;

  const [p] = await tx.execute<{ station_id: number | null }>(
    sql`select processing_station_id as station_id from products where id = ${opts.productId} and business_id = ${opts.businessId}`
  );
  if (await usable(p?.station_id)) return p!.station_id!;

  if (opts.categoryId) {
    const [c] = await tx.execute<{ station_id: number | null }>(
      sql`select processing_station_id as station_id from categories where id = ${opts.categoryId} and business_id = ${opts.businessId}`
    );
    if (await usable(c?.station_id)) return c!.station_id!;
  }

  const [u] = await tx.execute<{ station_id: number | null }>(
    sql`select default_station_id as station_id from users where id = ${opts.userId}`
  );
  if (await usable(u?.station_id)) return u!.station_id!;

  const [loc] = await tx.execute<{ station_id: number | null }>(
    sql`select default_station_id as station_id from locations where id = ${opts.locationId}`
  );
  if (await usable(loc?.station_id)) return loc!.station_id!;

  const stations = await tx.execute<{ id: number }>(sql`
    select ks.id from kitchen_stations ks
    where ks.business_id = ${opts.businessId} and ks.location_id = ${opts.locationId} and ks.is_active = true and ks.deleted_at is null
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
  if (!created) throw new AppError("No kitchen station is set up for this location");
  return created.id;
}

/** The next token. Tokens restart with the shop's day (docs/43 §3.5), so a place open past midnight keeps counting up. */
export async function nextToken(tx: Tx, businessId: number, locationId: number): Promise<string> {
  const [b] = await tx.execute<{ settings: unknown }>(sql`select settings from businesses where id = ${businessId}`);
  return await nextNumber(tx as never, { businessId, locationId, docType: 'token', now: new Date(Date.now() - dayStartOf(b) * 3_600_000) });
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

export async function sendToKitchen(tx: Tx, documentId: number, businessId: number, locationId: number, userId: number, o: { /** false: the counter prints the slip itself, or none is wanted (pos-orders.ts) */ stationPrints?: boolean } = {}): Promise<{ ticketIds: number[] }> {
  // Find kitchen lines not yet sent (no kitchen_ticket_lines row exists for them yet)
  const lines = await tx.execute<KitchenLine>(sql`
    select dl.id, dl.product_id, p.category_id, dl.quantity
    from document_lines dl
    join products p on p.id = dl.product_id
    where dl.document_id = ${documentId} and dl.is_kitchen_item = true
      and not exists (select 1 from kitchen_ticket_lines ktl where ktl.document_line_id = dl.id)
    order by dl.line_no, dl.id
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

    // all of the station's lines in two statements, not two per line (the order is still locked while this runs)
    if (stLines.length) {
      await tx.execute(sql`
        insert into kitchen_ticket_lines (ticket_id, document_line_id, station_id, status, quantity)
        values ${sql.join(stLines.map((l) => sql`(${ticket!.id}, ${l.id}, ${stationId}, 'sent', ${l.quantity})`), sql`, `)}
      `);
      // Store the ordered quantity on the document lines if not yet set
      await tx.execute(sql`
        update document_lines set ordered_quantity = coalesce(ordered_quantity, quantity)
        where id in (${sql.join(stLines.map((l) => sql`${l.id}`), sql`, `)})
      `);
    }

    await tx.execute(sql`
      insert into kitchen_events (ticket_id, event, actor, at)
      values (${ticket!.id}, 'sent', ${userId.toString()}, now())
    `);
    // the station's printer, if it has one: the paper ticket commits with the ticket itself
    if (o.stationPrints !== false) await queueKot(tx, Number(ticket!.id), kind);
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

    // The precondition is part of the UPDATE: a second tablet working from a stale read can't move a line backwards.
    const tsCol = status === 'preparing' ? sql`preparing_at` : status === 'ready' ? sql`ready_at` : sql`served_at`;
    const moved = await tx.execute<{ id: number }>(sql`update kitchen_ticket_lines set status = ${status}, ${tsCol} = now() where id = ${l.id} and status in ${validFrom[status]!} returning id`);
    if (!moved.length) continue;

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

/** Kitchen may no longer change the lines: the customer already has (part of) an invoice for this document. */
/** Sold by weight, or in kg / litres (`p` = products, `u` = the line's unit): the POS asks for its weight. */
export const BY_WEIGHT = sql`(p.sold_by_weight or lower(trim(coalesce(u.short_name, ''))) in ('kg', 'kgs', 'g', 'gm', 'gms', 'l', 'ltr', 'litre', 'liter'))`;

const linesLocked = (status: string, type: string) => status === 'invoiced' || status === 'partially_invoiced' || (type === 'sale' && status === 'final');

/**
 * Re-total an unbilled order after kitchen changed line quantities (confirmed weight / cancelled item):
 * subtotal, tax + breakup (less the bill discount's share), % discount, round-off (business POS setting) and payment status — same maths as computeTotals.
 * One statement: every value is derived from the line sums in the CTE.
 */
export async function recomputeOrderTotals(tx: Tx, documentId: number): Promise<void> {
  await tx.execute(sql`
    with l as (
      select coalesce(sum(line_total::numeric), 0) as subtotal,
             coalesce(sum(quantity::numeric * unit_tax::numeric), 0) as tax
      from document_lines where document_id = ${documentId}
    ), b as (
      select coalesce((select jsonb_agg(jsonb_build_object('component', q.component, 'rate', q.rate, 'amount', q.amount::text))
        from (select c->'component' as component, c->'rate' as rate, round(sum((c->>'amount')::numeric), 4) as amount
              from document_lines dl, jsonb_array_elements(dl.tax_breakup) c
              where dl.document_id = ${documentId} group by 1, 2) q), '[]'::jsonb) as breakup
    ), t as (
      select d.id, l.subtotal, l.tax, b.breakup, x.discount,
             l.subtotal - x.discount + d.shipping_charges::numeric + d.delivery_charge::numeric + d.packing_charge::numeric
               + coalesce((select sum((v->>'amount')::numeric) from jsonb_array_elements(d.other_charges) v), 0) as raw,
             coalesce((select (bz.settings->'pos'->>'round_to_whole') = 'true' from businesses bz where bz.id = d.business_id), false) as whole
      from documents d, l, b,
           lateral (select case when d.discount_type = 'percentage' then round(l.subtotal * d.discount_value::numeric / 100, 4) else d.discount_amount::numeric end as discount) x
      where d.id = ${documentId}
    ), g as (
      -- a bill discount lowers the taxable value: tax keeps (1 − discount ÷ subtotal), as in computeTotals
      select t.*, case when t.whole then round(t.raw, 0) else round(t.raw, 2) end as grand,
             case when t.discount > 0 and t.subtotal > 0 then 1 - t.discount / t.subtotal else 1 end as keep from t
    )
    update documents d
    -- the VAT inside the charges (charges_tax, VAT businesses) is unchanged here: the charges are; it rides on its rate's row
    set subtotal = g.subtotal, tax_amount = round(g.tax * g.keep, 4) + d.charges_tax, discount_amount = g.discount,
        tax_breakup = coalesce((select jsonb_agg(jsonb_set(e, '{amount}', to_jsonb((round((e->>'amount')::numeric * g.keep, 4)
            + case when d.charges_tax <> 0 and (e->>'rate')::numeric = d.charges_tax_rate then d.charges_tax else 0 end)::text))) from jsonb_array_elements(g.breakup) e), '[]'::jsonb)
          || case when d.charges_tax <> 0 and not exists (select 1 from jsonb_array_elements(g.breakup) e where (e->>'rate')::numeric = d.charges_tax_rate)
                  then jsonb_build_array(jsonb_build_object('component', 'VAT', 'rate', d.charges_tax_rate, 'amount', d.charges_tax::text)) else '[]'::jsonb end,
        grand_total = g.grand, round_off = g.grand - g.raw,
        payment_status = case when d.paid_total::numeric >= g.grand - 0.005 and g.grand > 0 then 'paid'
                              when d.paid_total::numeric > 0 then 'partial' else 'due' end,
        updated_at = now()
    from g where d.id = g.id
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
  // Lock the order first: billing holds this row while it copies the lines, so the weight can't change under an invoice.
  await tx.execute(sql`select d.id from documents d join kitchen_tickets kt on kt.document_id = d.id join kitchen_ticket_lines tl on tl.ticket_id = kt.id
    where tl.id = ${opts.ticketLineId} and kt.business_id = ${opts.businessId} for update of d`);
  const [t] = await tx.execute<{ ticket_id: number; document_line_id: number; document_id: number; order_status: string; order_type: string; ordered: string; current: string; editable: boolean; tolerance: string | null; product: string }>(sql`
    select tl.ticket_id, tl.document_line_id, kt.document_id, d.status as order_status, d.type as order_type,
           coalesce(dl.ordered_quantity, dl.quantity) as ordered, dl.quantity as current,
           -- the counter's WEIGH always takes the weight of an item sold by weight; the product's tick is about the station
           (p.qty_editable_in_kitchen or (${opts.confirmedFrom === 'counter'}::boolean and ${BY_WEIGHT})) as editable, p.kitchen_qty_tolerance_percent as tolerance, p.name as product
    from kitchen_ticket_lines tl
    join kitchen_tickets kt on kt.id = tl.ticket_id
    join documents d on d.id = kt.document_id
    join document_lines dl on dl.id = tl.document_line_id
    join products p on p.id = dl.product_id
    left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
    where tl.id = ${opts.ticketLineId} and kt.business_id = ${opts.businessId}
      and tl.status not in ('voided','moved','served')
  `);
  if (!t) throw new AppError("This item is no longer open on the station");

  let actual: Decimal;
  try { actual = D(opts.actualQty); } catch { throw new AppError("Enter a valid weight"); }
  if (!actual.isFinite() || actual.lte(0)) throw new AppError("Weight must be more than zero — cancel the item instead");
  const qty = s4(actual);
  const ordered = D(t.ordered);

  if (linesLocked(t.order_status, t.order_type) && !D(qty).eq(D(t.current))) {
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

  if (!linesLocked(t.order_status, t.order_type)) {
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

type OpenLine = { id: number; document_line_id: number; ticket_id: number; document_id: number };

/** Mark ticket lines voided (events + ticket roll-up), set-based. Returns the affected document ids. Document lines are untouched. */
async function voidTicketLines(tx: Tx, lines: OpenLine[], reason: string, userId: number): Promise<Set<number>> {
  if (!lines.length) return new Set();
  const ids = lines.map((l) => l.id);
  const ticketIds = [...new Set(lines.map((l) => l.ticket_id))];
  await tx.execute(sql`update kitchen_ticket_lines set status = 'voided', voided_at = now(), void_reason = ${reason} where id in ${ids}`);
  // a CANCEL slip for stations that print, listing only what was just cancelled
  for (const t of ticketIds) await queueKot(tx, Number(t), "void", lines.filter((l) => l.ticket_id === t).map((l) => Number(l.id)));
  await tx.execute(sql`
    insert into kitchen_events (line_id, event, reason, actor, at)
    select document_line_id, 'voided', ${reason}, ${userId.toString()}, now() from kitchen_ticket_lines where id in ${ids}
  `);
  for (const id of ticketIds) await rollUpTicketStatus(tx, id);
  // Nothing left to prepare on a ticket → it leaves the station screen by itself.
  await tx.execute(sql`update kitchen_tickets kt set status = 'served', bumped_at = now(), bumped_by = 'auto: all items cancelled'
    where kt.id in ${ticketIds} and kt.bumped_at is null
      and not exists (select 1 from kitchen_ticket_lines where ticket_id = kt.id and status not in ('voided','moved'))`);
  return new Set(lines.map((l) => Number(l.document_id)));
}

/** Cancel single items from the station / counter. Only for unbilled orders: the order line is zeroed so it is not billed. */
export async function voidKitchenLines(tx: Tx, lineIds: number[], reason: string, userId: number, businessId: number): Promise<void> {
  if (!lineIds.length) return;
  // Same lock order as billing (document first) — see confirmLineQuantity.
  await tx.execute(sql`select d.id from documents d join kitchen_tickets kt on kt.document_id = d.id join kitchen_ticket_lines tl on tl.ticket_id = kt.id
    where tl.id in ${lineIds} and kt.business_id = ${businessId} order by d.id for update of d`);
  const lines = await tx.execute<OpenLine & { order_status: string; order_type: string }>(sql`
    select tl.id, tl.document_line_id, tl.ticket_id, kt.document_id, d.status as order_status, d.type as order_type
    from kitchen_ticket_lines tl
    join kitchen_tickets kt on kt.id = tl.ticket_id
    join documents d on d.id = kt.document_id
    where tl.id in ${lineIds} and kt.business_id = ${businessId} and tl.status not in ('voided','moved','served')
    for update of tl
  `);
  if (lines.some((l) => linesLocked(l.order_status, l.order_type))) {
    throw new AppError("This order is already paid — the counter must cancel the bill (with refund) instead of cancelling the item here");
  }
  if (!lines.length) return;
  const docIds = await voidTicketLines(tx, [...lines], reason, userId);
  // The cancelled item must not be billed: zero the order line so the counter's total drops (kitchen-orders.md §4b step 3).
  await tx.execute(sql`update document_lines set quantity = 0, line_total = 0, tax_breakup = '[]'::jsonb,
    kitchen_note = coalesce(kitchen_note || ' · ', '') || 'CANCELLED: ' || ${reason}
    where id in ${lines.map((l) => l.document_line_id)}`);
  for (const d of docIds) { await recomputeOrderTotals(tx, d); await rollUpKitchenStatus(tx, d); }
}

/**
 * Fewer of an item than was ordered (order-edit.ts): the ticket keeps its place and shows the new amount, and a station that
 * prints gets a CANCEL slip for the difference, unless it was already made. The caller re-totals the order.
 */
export async function reduceKitchenLine(tx: Tx, ticketLineId: number, quantity: string, reason: string, userId: number): Promise<void> {
  const [t] = await tx.execute<{ ticket_id: number; document_line_id: number; quantity: string; status: string }>(sql`select ticket_id, document_line_id, coalesce(confirmed_qty, quantity)::text as quantity, status from kitchen_ticket_lines where id = ${ticketLineId}`);
  if (!t) return;
  await tx.execute(sql`update kitchen_ticket_lines set quantity = ${quantity}, confirmed_qty = case when confirmed_qty is null then null else ${quantity}::numeric end where id = ${ticketLineId}`);
  await tx.execute(sql`insert into kitchen_events (line_id, event, reason, actor, at) values (${t.document_line_id}, 'qty_changed', ${`${reason}: ${Number(t.quantity)} → ${Number(quantity)}`}, ${userId.toString()}, now())`);
  if (t.status === "sent" || t.status === "preparing") await queueKot(tx, Number(t.ticket_id), "void", [ticketLineId], { [ticketLineId]: D(t.quantity).minus(quantity).toString() });
}

/** Whole order / sale cancelled: take every open item off the stations, keep the document lines as history. */
export async function voidOrderTickets(tx: Tx, documentId: number, reason: string, userId: number): Promise<void> {
  const lines = await tx.execute<OpenLine>(sql`
    select tl.id, tl.document_line_id, tl.ticket_id, kt.document_id
    from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id
    where kt.document_id = ${documentId} and tl.status not in ('voided','moved','served')
  `);
  await voidTicketLines(tx, [...lines], reason, userId);
  await tx.execute(sql`update kitchen_tickets set status = 'voided' where document_id = ${documentId} and status <> 'served'`);
  await tx.execute(sql`update documents set kitchen_status = 'voided', updated_at = now() where id = ${documentId}`);
}

/**
 * Counter override ("Complete order" before the station pressed Done): every open item is marked handed over at its
 * current quantity and the tickets leave the station screens. Logged as a kitchen event. Returns the rolled-up status.
 */
export async function forceCompleteKitchen(tx: Tx, documentId: number, actor: string): Promise<string> {
  await tx.execute(sql`
    with u as (
      update kitchen_ticket_lines tl
      set status = 'served', preparing_at = coalesce(preparing_at, now()), ready_at = coalesce(ready_at, now()), served_at = now(),
          confirmed_qty = coalesce(confirmed_qty, quantity), confirmed_by = coalesce(confirmed_by, ${actor}), confirmed_at = coalesce(confirmed_at, now())
      from kitchen_tickets kt
      where kt.id = tl.ticket_id and kt.document_id = ${documentId} and tl.status in ('sent','preparing','ready')
      returning tl.document_line_id
    )
    insert into kitchen_events (line_id, event, reason, actor, at)
    select document_line_id, 'served', 'completed at counter', ${actor}, now() from u
  `);
  await tx.execute(sql`update kitchen_tickets set status = 'served', bumped_at = coalesce(bumped_at, now()), bumped_by = coalesce(bumped_by, ${`counter: ${actor}`})
    where document_id = ${documentId} and status in ('sent','preparing','ready')`);
  return rollUpKitchenStatus(tx, documentId);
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
  // st null = every kitchen item was cancelled: nothing to wait for, the rest of the order is billable.
  if (st === 'ready' || st === 'served' || st === null) await tx.execute(sql`update documents set status = 'ready' where id = ${documentId} and type = 'sales_order' and status = 'confirmed'`);
  else if (st === 'sent' || st === 'preparing') await tx.execute(sql`update documents set status = 'confirmed' where id = ${documentId} and type = 'sales_order' and status = 'ready'`);
  return st ?? 'none';
}

export async function checkAllReady(tx: Tx, documentId: number): Promise<boolean> {
  const st = await rollUpKitchenStatus(tx, documentId);
  return st === 'ready' || st === 'served' || st === 'none';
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
    table_name: string | null;
    doc_notes: string | null;
    order_status: string;
    doc_type: string;
    customer_name: string | null;
    customer_mobile: string | null;
    promised_at: string | null;
  }>(sql`
    select 
      kt.id, kt.ticket_no, kt.kind, kt.status, kt.created_at::text, kt.bumped_at::text, kt.fire_at::text,
      d.id as document_id, d.token_no, d.order_type, (select t.name from tables_ t where t.id = d.table_id) as table_name, d.notes as doc_notes, d.status as order_status, d.type as doc_type,
      -- the walk-in customer shows as no customer
      case when c.is_default then nullif(d.meta->'online'->>'name', '') else c.display_name end as customer_name,
      case when c.is_default then null else c.mobile end as customer_mobile, d.promised_at::text
    from kitchen_tickets kt
    join documents d on d.id = kt.document_id
    left join contacts c on c.id = d.contact_id
    where kt.station_id = ${stationId}
      and kt.status in ('sent', 'preparing', 'ready')
    order by 
      case when kt.kind = 'void' then 0 when kt.status = 'ready' then 1 else 2 end,
      -- orders booked for a later day wait behind today's work
      coalesce(d.promised_at, kt.created_at) asc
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
    left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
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
    table: t.table_name,
    notes: t.doc_notes,
    customerName: t.customer_name,
    customerMobile: t.customer_mobile,
    promisedAt: t.promised_at,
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
    select kt.id from kitchen_tickets kt join documents d on d.id = kt.document_id
    where kt.station_id = ${stationId} and kt.status = 'served' and kt.bumped_at > now() - interval '30 minutes'
      and coalesce(kt.bumped_by, '') not like 'auto:%' and coalesce(kt.bumped_by, '') not like 'counter:%'
      and d.status <> 'cancelled' and d.delivery_status is distinct from 'delivered'
      and exists (select 1 from kitchen_ticket_lines tl where tl.ticket_id = kt.id and tl.status = 'served')
    order by kt.bumped_at desc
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
