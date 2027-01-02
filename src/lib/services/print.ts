import { sql } from "drizzle-orm";
import type { Tx } from "./stock";
import { AppError } from "@/lib/errors";
import { qrLine } from "@/lib/print/escpos";
import { displayTimeZone } from "@/lib/format";
import { kitchenInstructions } from "./recipe-instructions";

export async function enqueueJob(tx: Tx, opts: {
  businessId: number; locationId: number; printerId: number;
  kind: 'kot' | 'bill' | 'test' | 'void' | 'label';
  payload: string;
  previewText?: string;
  refTable?: string; refId?: number;
}): Promise<number> {
  const [job] = await tx.execute<{ id: number }>(sql`
    insert into print_jobs (business_id, location_id, printer_id, kind, payload, preview_text, ref_table, ref_id, status, created_at)
    values (${opts.businessId}, ${opts.locationId}, ${opts.printerId}, ${opts.kind}, ${opts.payload}, ${opts.previewText ?? null}, ${opts.refTable ?? null}, ${opts.refId ?? null}, 'queued', now())
    returning id
  `);
  return Number(job!.id); // bigint arrives as text
}

const MAX_PRINT_ATTEMPTS = 5;

/** The agent behind a presented API key (stored as its SHA-256 hex — the key itself is never kept). */
export async function agentForKey(tx: Tx, apiKey: string) {
  if (!apiKey) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
  const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const [a] = await tx.execute<{ id: number; business_id: number; location_id: number }>(sql`select id, business_id, location_id from print_agents where api_key_hash = ${hash} and is_active = true`);
  return a ? { id: Number(a.id), businessId: Number(a.business_id), locationId: Number(a.location_id) } : null;
}

/**
 * Hand queued jobs to an agent. One statement (the row locks live as long as the UPDATE), only for printers of the
 * agent's own business; a job claimed but never acknowledged (agent crashed) is handed out again after 2 minutes.
 */
export async function claimJobs(tx: Tx, agent: { id: number; businessId: number }, printerIds: number[]): Promise<Array<{ id: number; printerId: number; payload: string; kind: string }>> {
  if (!printerIds.length) return [];
  const jobs = await tx.execute<{ id: number; printer_id: number; payload: string; kind: string }>(sql`
    update print_jobs set status = 'sent', claimed_at = now(), attempts = attempts + 1
    where id in (
      select j.id from print_jobs j join printers p on p.id = j.printer_id
      where j.business_id = ${agent.businessId} and p.business_id = ${agent.businessId}
        and (p.print_agent_id is null or p.print_agent_id = ${agent.id})
        and j.printer_id in ${printerIds} and j.attempts < ${MAX_PRINT_ATTEMPTS}
        and (j.status in ('queued', 'failed') or (j.status = 'sent' and j.claimed_at < now() - interval '2 minutes'))
      order by j.id asc limit 20
      for update of j skip locked)
    returning id, printer_id, payload, kind
  `);
  return jobs.map(j => ({ id: Number(j.id), printerId: Number(j.printer_id), payload: j.payload, kind: j.kind })).sort((x, y) => x.id - y.id);
}

/**
 * Agent reports the outcome of a job it claimed. Returns false when the job isn't this business's (or, for a print
 * agent, its location's — it is only ever handed those) or wasn't handed out.
 */
export async function ackJob(tx: Tx, agent: { businessId: number; locationId?: number | null }, jobId: number, success: boolean, error?: string): Promise<boolean> {
  const rows = await tx.execute<{ id: number }>(sql`
    update print_jobs
    set status = ${success ? 'printed' : 'failed'},
        last_error = ${success ? null : (error ?? "failed").slice(0, 500)},
        printed_at = case when ${success} then now() else printed_at end,
        -- a receipt picture (lib/print/picture.ts) is ~150 KB: not kept once it is on paper
        payload = case when ${success} and payload like '@@IMG:%' then '' else payload end
    where id = ${jobId} and business_id = ${agent.businessId} and status = 'sent'
      ${agent.locationId == null ? sql`` : sql`and location_id = ${agent.locationId}`}
    returning id
  `);
  return rows.length > 0;
}

function padRight(str: string, length: number): string {
  return str.length >= length ? str.substring(0, length) : str + ' '.repeat(length - str.length);
}

function padLeft(str: string, length: number): string {
  return str.length >= length ? str.substring(0, length) : ' '.repeat(length - str.length) + str;
}

/** Word-wrap to `width` columns (a word longer than the line is cut). */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      for (let word = w; word.length; ) {
        const piece = word.slice(0, width); word = word.slice(width);
        if (!cur) cur = piece;
        else if (cur.length + 1 + piece.length <= width) cur += ` ${piece}`;
        else { out.push(cur); cur = piece; }
      }
    }
    out.push(cur);
  }
  return out;
}

function center(str: string, length: number): string {
  if (str.length >= length) return str.substring(0, length);
  const left = Math.floor((length - str.length) / 2);
  return ' '.repeat(left) + str + ' '.repeat(length - str.length - left);
}

export function renderKot(ticket: {
  tokenNo: string | null; orderType: string | null; tableName: string | null;
  kind: string; // new | added | void | reprint
  stationName: string;
  promisedAt: Date | null;
  lines: Array<{ name: string; quantity: string; unit: string; note: string | null; modifiers: string | null; /** how to prepare it (the recipe's text) */ instructions?: string | null }>;
  serverName: string;
  createdAt: Date;
  width?: number; timeZone?: string;
}): string {
  const WIDTH = Math.max(24, Math.min(64, ticket.width ?? 48));
  const TZ = ticket.timeZone ?? displayTimeZone();
  const DASHES = '-'.repeat(WIDTH);
  const EQUALS = '='.repeat(WIDTH);
  
  const lines: string[] = [];
  
  if (ticket.kind === 'void') lines.push(center('*** CANCEL ***', WIDTH));
  else if (ticket.kind === 'added') lines.push(center('*** ADDED ***', WIDTH));
  else if (ticket.kind === 'reprint') lines.push(center('*** REPRINT ***', WIDTH));
  else lines.push(center('*** NEW ORDER ***', WIDTH));
  
  lines.push(center(`STATION: ${ticket.stationName.toUpperCase()}`, WIDTH));
  lines.push(DASHES);
  
  if (ticket.tokenNo) lines.push(`Token: ${ticket.tokenNo}`);
  if (ticket.orderType) lines.push(`Type:  ${ticket.orderType.toUpperCase()}`);
  if (ticket.tableName) lines.push(`Table: ${ticket.tableName}`);
  
  const formattedDate = ticket.createdAt.toLocaleString('en-IN', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
  lines.push(`Date:  ${formattedDate}`);
  
  if (ticket.promisedAt) {
    const promised = ticket.promisedAt.toLocaleTimeString('en-IN', { timeZone: TZ, timeStyle: 'short' });
    lines.push(`Promised: ${promised}`);
  }
  
  lines.push(DASHES);
  lines.push(padRight('QTY ITEM', WIDTH));
  lines.push(DASHES);
  
  for (const l of ticket.lines) {
    const qtyStr = padLeft(`${Number(l.quantity)}${l.unit && !/^(pc|pcs|nos?)$/i.test(l.unit) ? l.unit : ''}`, 6);
    const itemLines = l.name.match(new RegExp(`.{1,${WIDTH - 7}}`, 'g')) || [];
    
    lines.push(`${qtyStr} ${itemLines[0]}`);
    for (let i = 1; i < itemLines.length; i++) {
      lines.push(`       ${itemLines[i]}`);
    }
    
    if (l.modifiers && l.modifiers !== '[]' && l.modifiers !== 'null') {
      try {
        const mods = JSON.parse(l.modifiers);
        for (const m of mods) {
          lines.push(`      + ${m.name}`);
        }
      } catch {
        // ignore malformed modifiers JSON
      }
    }
    
    if (l.note) {
      lines.push(`      Note: ${l.note}`);
    }

    if (l.instructions?.trim()) {
      // blank lines and indents in the text only waste paper
      for (const x of wrap(`How to prepare: ${l.instructions.trim()}`, WIDTH - 6)) if (x) lines.push(`      ${x}`);
    }
  }
  
  lines.push(DASHES);
  lines.push(`Server: ${ticket.serverName}`);
  lines.push(EQUALS);
  
  return lines.join('\n');
}

/**
 * A customer's bill as plain text for a thermal printer (ESC/POS bytes via lib/print/escpos.ts). Optional, for the
 * sale receipt (services/sale-receipt.ts): a line `note` (e.g. "Used · IMEI … · Margin scheme") printed under it,
 * `taxLines` (the GST breakup, tax-inclusive) printed instead of the single Tax line, and a `declaration` (the
 * margin-scheme wording) printed above the footer. A margin-scheme line's tax is never in `taxLines`. A `title` (e.g.
 * "Simplified Tax Invoice") prints under the shop's address and a `qr` (the Saudi ZATCA QR text) above the footer.
 */
export function renderBill(doc: {
  businessName: string; locationName: string; address: string;
  docNo: string | null; tokenNo: string | null; docDate: Date;
  customerName: string | null; lines: Array<{ name: string; qty: string; price: string; total: string; note?: string | null }>;
  subtotal: string; discount: string; tax: string; grandTotal: string;
  payments: Array<{ method: string; amount: string }>;
  change: string; footerText: string;
  taxLines?: Array<{ label: string; amount: string }>;
  declaration?: string | null;
  timeZone?: string;
  customerLabel?: string;
  balanceDue?: string | null;
  title?: string | null;
  /** "GSTIN: …" / "VAT no.: …" under the address, as on the browser receipt. */
  taxNo?: string | null;
  qr?: string | null;
}): string {
  const WIDTH = 48;
  const DASHES = '-'.repeat(WIDTH);
  const EQUALS = '='.repeat(WIDTH);
  
  const lines: string[] = [];
  
  lines.push(center(doc.businessName, WIDTH));
  lines.push(center(doc.locationName, WIDTH));
  
  const addressLines = doc.address.match(/.{1,48}/g) || [];
  for (const line of addressLines) lines.push(center(line, WIDTH));
  if (doc.taxNo) lines.push(center(doc.taxNo, WIDTH));
  if (doc.title) lines.push(center(doc.title, WIDTH));
  
  lines.push(DASHES);
  
  if (doc.docNo) lines.push(`Bill No: ${doc.docNo}`);
  if (doc.tokenNo) lines.push(`Token:   ${doc.tokenNo}`);
  
  const formattedDate = doc.docDate.toLocaleString('en-IN', { timeZone: doc.timeZone ?? displayTimeZone(), dateStyle: 'short', timeStyle: 'short' });
  lines.push(`Date:    ${formattedDate}`);
  
  if (doc.customerName) lines.push(`${padRight(`${doc.customerLabel ?? 'Guest'}:`, 8)} ${doc.customerName}`);
  
  lines.push(DASHES);
  lines.push(padRight('ITEM', 24) + padLeft('QTY', 6) + padLeft('PRICE', 9) + padLeft('TOTAL', 9));
  lines.push(DASHES);
  
  for (const l of doc.lines) {
    const qty = Number(l.qty).toString();
    const price = Number(l.price).toFixed(2);
    const total = Number(l.total).toFixed(2);
    
    const nameLines = l.name.match(/.{1,24}/g) || [];
    
    lines.push(padRight(nameLines[0] || '', 24) + padLeft(qty, 6) + padLeft(price, 9) + padLeft(total, 9));
    for (let i = 1; i < nameLines.length; i++) {
      lines.push(padRight(nameLines[i] || '', 24));
    }
    if (l.note) for (const n of wrap(l.note, WIDTH - 2)) lines.push(`  ${n}`);
  }
  
  lines.push(DASHES);
  
  lines.push(padRight('Subtotal:', 39) + padLeft(Number(doc.subtotal).toFixed(2), 9));
  if (Number(doc.discount) > 0) {
    lines.push(padRight('Discount:', 39) + padLeft('-' + Number(doc.discount).toFixed(2), 9));
  }
  if (!doc.taxLines && Number(doc.tax) > 0) {
    lines.push(padRight('Tax:', 39) + padLeft(Number(doc.tax).toFixed(2), 9));
  }
  
  lines.push(EQUALS);
  lines.push(padRight('GRAND TOTAL:', 39) + padLeft(Number(doc.grandTotal).toFixed(2), 9));
  lines.push(EQUALS);
  for (const tl of doc.taxLines ?? []) lines.push(padRight(`  ${tl.label}`, 39) + padLeft(Number(tl.amount).toFixed(2), 9));
  
  if (doc.payments.length) {
    lines.push('PAYMENTS:');
    for (const p of doc.payments) {
      lines.push(padRight(`  ${p.method}:`, 39) + padLeft(Number(p.amount).toFixed(2), 9));
    }
  }
  
  if (Number(doc.change) > 0) {
    lines.push(padRight('CHANGE:', 39) + padLeft(Number(doc.change).toFixed(2), 9));
  }
  if (doc.balanceDue && Number(doc.balanceDue) > 0.005) {
    lines.push(padRight('BALANCE DUE:', 39) + padLeft(Number(doc.balanceDue).toFixed(2), 9));
  }
  
  lines.push(DASHES);
  if (doc.declaration) {
    for (const d of wrap(doc.declaration, WIDTH)) lines.push(d);
    lines.push(DASHES);
  }
  
  if (doc.qr) lines.push(qrLine(doc.qr));
  
  if (doc.footerText) {
    const fLines = doc.footerText.split('\n');
    for (const f of fLines) {
      const chunks = f.match(/.{1,48}/g) || [];
      for (const c of chunks) lines.push(center(c, WIDTH));
    }
  }
  
  // the shop's own footer replaces the stock line (it printed both, so "thank you" came twice)
  if (!doc.footerText.trim()) lines.push(center('Thank You! Visit Again!', WIDTH));
  
  return lines.join('\n');
}

// ---- kitchen tickets on paper (kitchen-orders.md §3) ----

export type KotKind = "new" | "added" | "void" | "reprint";

/**
 * Queue the paper copy of one kitchen ticket, when its station prints (Settings › Kitchen stations › Printer). `void`
 * lists only `lineIds` (the items just cancelled); the others list the ticket's items still to make. Runs inside the
 * caller's transaction, so a ticket and its print job commit together. Returns the job id, or null when nothing prints.
 */
export async function queueKot(tx: Tx, ticketId: number, kind: KotKind, lineIds?: number[], /** ticket line → how much of it, when not the whole line (an order changed to fewer) */ amounts?: Record<number, string>): Promise<number | null> {
  const [t] = await tx.execute<{ business_id: number; location_id: number; created_at: Date; station: string; printer_id: number | null; chars: number | null;
    token_no: string | null; order_type: string | null; promised_at: Date | null; table_name: string | null; server: string | null; tz: string | null; settings: Record<string, unknown> | null; modules: Record<string, boolean> | null }>(sql`
    select kt.business_id, kt.location_id, kt.created_at, st.name as station, p.id as printer_id, p.chars_per_line as chars,
      d.token_no, d.order_type, d.promised_at, case when tb.kind <> 'link' then tb.name end as table_name, trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) as server, b.time_zone as tz, b.settings, b.enabled_modules as modules
    from kitchen_tickets kt
    join kitchen_stations st on st.id = kt.station_id
    left join printers p on p.id = st.printer_id and p.is_active and p.business_id = kt.business_id
    join documents d on d.id = kt.document_id
    left join tables_ tb on tb.id = d.table_id
    left join users u on u.id = kt.created_by
    join businesses b on b.id = kt.business_id
    where kt.id = ${ticketId}`);
  if (!t?.printer_id) return null;
  const lines = await tx.execute<{ id: number; name: string; quantity: string; unit: string | null; note: string | null; modifiers: unknown; variation_id: number | null }>(sql`
    select tl.id, dl.variation_id, coalesce(nullif(dl.description, ''), pr.name) as name, coalesce(tl.quantity, dl.quantity)::text as quantity, un.short_name as unit,
      dl.kitchen_note as note, dl.modifiers
    from kitchen_ticket_lines tl join document_lines dl on dl.id = tl.document_line_id
    left join products pr on pr.id = dl.product_id left join units un on un.id = dl.unit_id
    where tl.ticket_id = ${ticketId} and ${kind === "void" ? sql`tl.id in ${lineIds?.length ? lineIds : [0]}` : sql`tl.status not in ('voided', 'moved')`}
    order by tl.id`);
  if (!lines.length) return null;
  const prepare = kind === "void" ? null : await kitchenInstructions(tx, { id: Number(t.business_id), settings: t.settings, enabledModules: t.modules }, lines.map((l) => Number(l.variation_id ?? 0)));
  const text = renderKot({
    tokenNo: t.token_no, orderType: t.order_type, tableName: t.table_name, kind, stationName: t.station, promisedAt: t.promised_at ? new Date(t.promised_at) : null,
    lines: lines.map((l) => ({ name: l.name, quantity: amounts?.[Number(l.id)] ?? l.quantity, unit: l.unit ?? "", note: l.note, modifiers: l.modifiers == null ? null : JSON.stringify(l.modifiers), instructions: prepare?.get(Number(l.variation_id)) ?? null })),
    serverName: t.server || "-", createdAt: kind === "new" || kind === "added" ? new Date(t.created_at) : new Date(), width: t.chars ?? 48, timeZone: t.tz ?? undefined,
  });
  return enqueueJob(tx, { businessId: Number(t.business_id), locationId: Number(t.location_id), printerId: Number(t.printer_id), kind: kind === "void" ? "void" : "kot",
    payload: text, previewText: text, refTable: "kitchen_tickets", refId: ticketId });
}

/** Print every kitchen ticket of an order again (counter › Reprint). Returns how many tickets were queued. */
export async function reprintOrderKots(tx: Tx, businessId: number, documentId: number): Promise<number> {
  const tickets = await tx.execute<{ id: number }>(sql`select id from kitchen_tickets where document_id = ${documentId} and business_id = ${businessId}
    and status <> 'voided' order by ticket_no`);
  let n = 0;
  for (const t of tickets) if (await queueKot(tx, Number(t.id), "reprint")) n++;
  return n;
}

/** A test page for one printer (Settings › Printers › Test print). */
export async function queueTestPrint(tx: Tx, businessId: number, printerId: number): Promise<number> {
  const [p] = await tx.execute<{ id: number; name: string; location_id: number | null; ip: string | null; port: number; chars: number; connection: string }>(sql`
    select p.id, p.name, p.connection, coalesce(p.location_id, (select id from locations where business_id = ${businessId} order by id limit 1)) as location_id,
      p.ip_address as ip, p.port, p.chars_per_line as chars from printers p where p.id = ${printerId} and p.business_id = ${businessId}`);
  if (!p) throw new AppError("Printer not found");
  if (!p.location_id) throw new AppError("Give the printer a location first");
  const w = Math.max(24, Math.min(64, p.chars ?? 48));
  const text = [center("*** TEST PRINT ***", w), center(p.name, w), "-".repeat(w), p.connection === "bluetooth" ? "Connection: Bluetooth" : `Address: ${p.ip ?? "-"}:${p.port}`, `Width:   ${w} characters`,
    "1234567890".repeat(Math.ceil(w / 10)).slice(0, w), "If this line is complete, the width is right.", "-".repeat(w), new Date().toISOString()].join("\n");
  return enqueueJob(tx, { businessId, locationId: Number(p.location_id), printerId, kind: "test", payload: text, previewText: text, refTable: "printers", refId: printerId });
}

/**
 * Print jobs that need staff attention at a location: failed for good (5 tries), or still not printed after 90 s.
 * The counter shows them as "Kitchen ticket not printed" with Retry / Dismiss.
 */
export async function printProblems(tx: Tx, businessId: number, locationId: number) {
  const rows = await tx.execute<{ id: number; kind: string; printer: string; last_error: string | null; created_at: Date; token_no: string | null; status: string }>(sql`
    select j.id, j.kind, p.name as printer, j.last_error, j.created_at, d.token_no, j.status
    from print_jobs j join printers p on p.id = j.printer_id
    left join kitchen_tickets kt on j.ref_table = 'kitchen_tickets' and kt.id = j.ref_id
    left join documents d on d.id = kt.document_id
    where j.business_id = ${businessId} and j.location_id = ${locationId} and j.created_at > now() - interval '12 hours'
      and ((j.status = 'failed' and j.attempts >= ${MAX_PRINT_ATTEMPTS}) or (j.status in ('queued', 'sent', 'failed') and j.created_at < now() - interval '90 seconds'))
    order by j.id desc limit 20`);
  return rows.map((r) => ({ id: Number(r.id), kind: r.kind, printer: r.printer, error: r.last_error, at: new Date(r.created_at), token: r.token_no, status: r.status }));
}

/** Retry (back in the queue, tries reset) or dismiss (cancelled) a job from the counter alert. */
export async function settlePrintJob(tx: Tx, businessId: number, jobId: number, how: "retry" | "dismiss"): Promise<boolean> {
  const r = await tx.execute<{ id: number }>(how === "retry"
    ? sql`update print_jobs set status = 'queued', attempts = 0, last_error = null, claimed_at = null where id = ${jobId} and business_id = ${businessId} and status <> 'printed' returning id`
    : sql`update print_jobs set status = 'cancelled' where id = ${jobId} and business_id = ${businessId} and status <> 'printed' returning id`);
  return r.length > 0;
}

export type ClaimedJob = { id: number; kind: string; payload: string; printer: { id: number; name: string; ip: string | null; port: number; profile: string; cut: boolean; buzzer: boolean } };

/**
 * Hand queued jobs of network printers to whoever prints them: a print agent (its location's printers) or the desktop
 * app's own runner (agentId 0, every network printer in this database). Same rules as claimJobs (one statement, skip
 * locked, 5 tries, a lost claim re-issued after 2 minutes).
 */
export async function claimNetworkJobs(tx: Tx, who: { agentId: number; businessId: number; locationId: number | null; /** only jobs of these printers (lib/print/run.ts) */ printerIds?: number[] }): Promise<ClaimedJob[]> {
  if (who.printerIds && !who.printerIds.length) return [];
  return claimWhere(tx, who.businessId, sql`p.connection = 'network' and coalesce(p.ip_address, '') <> '' ${who.locationId == null ? sql`` : sql`and j.location_id = ${who.locationId}`}
    ${who.printerIds ? sql`and p.id in (${sql.join(who.printerIds.map((n) => sql`${n}`), sql`, `)})` : sql``}`);
}

/**
 * Jobs of Bluetooth printers (kitchen-orders.md §3, "Bluetooth"): printed by the tablet or PC the printer is paired
 * with — the app on that device names the printers it holds and sends the bytes itself. Same rules as the others;
 * `locationId` limits a station screen unlocked with its PIN to its own location.
 */
export async function claimBluetoothJobs(tx: Tx, who: { businessId: number; locationId?: number | null }, printerIds: number[]): Promise<ClaimedJob[]> {
  const ids = [...new Set(printerIds.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
  if (!ids.length) return [];
  return claimWhere(tx, who.businessId, sql`p.connection = 'bluetooth' and p.id in ${ids} ${who.locationId == null ? sql`` : sql`and j.location_id = ${who.locationId}`}`);
}

async function claimWhere(tx: Tx, businessId: number, which: ReturnType<typeof sql>): Promise<ClaimedJob[]> {
  const rows = await tx.execute<{ id: number; kind: string; payload: string; printer_id: number; name: string; ip: string | null; port: number; profile: string; cut: boolean; buzzer: boolean }>(sql`
    with c as (
      update print_jobs set status = 'sent', claimed_at = now(), attempts = attempts + 1
      where id in (
        select j.id from print_jobs j join printers p on p.id = j.printer_id
        where j.business_id = ${businessId} and p.business_id = ${businessId} and p.is_active and ${which}
          and j.attempts < ${MAX_PRINT_ATTEMPTS}
          and (j.status in ('queued', 'failed') or (j.status = 'sent' and j.claimed_at < now() - interval '2 minutes'))
        order by j.id asc limit 20
        for update of j skip locked)
      returning id, kind, payload, printer_id)
    select c.id, c.kind, c.payload, p.id as printer_id, p.name, p.ip_address as ip, p.port, p.profile, p.cut, p.buzzer
    from c join printers p on p.id = c.printer_id order by c.id`);
  return rows.map((r) => ({ id: Number(r.id), kind: r.kind, payload: r.payload,
    printer: { id: Number(r.printer_id), name: r.name, ip: r.ip, port: Number(r.port), profile: r.profile, cut: r.cut, buzzer: r.buzzer } }));
}

// ---- print agents: a shop PC that prints the website's orders (Settings › Printers › Print agents) ----

/** `BOPA-<business>-<secret>`: the business part tells the website which company's database to open. */
export const agentKeyBusiness = (key: string): number | null => { const m = /^BOPA-(\d+)-[A-Za-z0-9_-]{30,}$/.exec(key.trim()); return m ? Number(m[1]) : null; };

export async function createPrintAgent(tx: Tx, businessId: number, locationId: number, name: string): Promise<string> {
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where id = ${locationId} and business_id = ${businessId}`);
  if (!loc) throw new AppError("Pick a location", "locationId");
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = `BOPA-${businessId}-${btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  await tx.execute(sql`insert into print_agents (business_id, location_id, name, api_key_hash, is_active) values (${businessId}, ${locationId}, ${name}, ${hash}, true)`);
  return key; // shown once
}

export async function listPrintAgents(tx: Tx, businessId: number) {
  const rows = await tx.execute<{ id: number; name: string; location: string; last_seen_at: Date | null; version: string | null; is_active: boolean }>(sql`
    select a.id, a.name, l.name as location, a.last_seen_at, a.version, a.is_active from print_agents a join locations l on l.id = a.location_id
    where a.business_id = ${businessId} order by a.is_active desc, a.id desc`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, location: r.location, lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at) : null, version: r.version, isActive: r.is_active }));
}

export async function revokePrintAgent(tx: Tx, businessId: number, agentId: number): Promise<void> {
  await tx.execute(sql`update print_agents set is_active = false where id = ${agentId} and business_id = ${businessId}`);
}
