import { sql } from "drizzle-orm";
import type { Tx } from "./stock";

export async function enqueueJob(tx: Tx, opts: {
  businessId: number; locationId: number; printerId: number;
  kind: 'kot' | 'bill' | 'test' | 'void';
  payload: string;
  previewText?: string;
  refTable?: string; refId?: number;
}): Promise<number> {
  const [job] = await tx.execute<{ id: number }>(sql`
    insert into print_jobs (business_id, location_id, printer_id, kind, payload, preview_text, ref_table, ref_id, status, created_at)
    values (${opts.businessId}, ${opts.locationId}, ${opts.printerId}, ${opts.kind}, ${opts.payload}, ${opts.previewText ?? null}, ${opts.refTable ?? null}, ${opts.refId ?? null}, 'queued', now())
    returning id
  `);
  return job!.id;
}

export async function claimJobs(tx: Tx, agentId: number, printerIds: number[]): Promise<Array<{ id: number; printerId: number; payload: string; kind: string }>> {
  if (!printerIds.length) return [];
  const jobs = await tx.execute<{ id: number; printer_id: number; payload: string; kind: string }>(sql`
    select id, printer_id, payload, kind from print_jobs
    where printer_id = any(${printerIds}) and status = 'queued'
    order by id asc
    for update skip locked
  `);
  
  if (jobs.length) {
    const ids = jobs.map(j => j.id);
    await tx.execute(sql`update print_jobs set status = 'sent' where id = any(${ids})`);
  }
  
  return jobs.map(j => ({ id: j.id, printerId: j.printer_id, payload: j.payload, kind: j.kind }));
}

export async function ackJob(tx: Tx, jobId: number, success: boolean, error?: string): Promise<void> {
  const status = success ? 'printed' : 'failed';
  await tx.execute(sql`
    update print_jobs
    set status = ${status},
        attempts = attempts + 1,
        last_error = ${error ?? null},
        printed_at = case when ${success} then now() else printed_at end
    where id = ${jobId}
  `);
}

function padRight(str: string, length: number): string {
  return str.length >= length ? str.substring(0, length) : str + ' '.repeat(length - str.length);
}

function padLeft(str: string, length: number): string {
  return str.length >= length ? str.substring(0, length) : ' '.repeat(length - str.length) + str;
}

function center(str: string, length: number): string {
  if (str.length >= length) return str.substring(0, length);
  const left = Math.floor((length - str.length) / 2);
  return ' '.repeat(left) + str + ' '.repeat(length - str.length - left);
}

export function renderKot(ticket: {
  tokenNo: string | null; orderType: string | null; tableName: string | null;
  kind: string; // new | added | void
  stationName: string;
  promisedAt: Date | null;
  lines: Array<{ name: string; quantity: string; unit: string; note: string | null; modifiers: string | null }>;
  serverName: string;
  createdAt: Date;
}): string {
  const WIDTH = 48;
  const DASHES = '-'.repeat(WIDTH);
  const EQUALS = '='.repeat(WIDTH);
  
  const lines: string[] = [];
  
  if (ticket.kind === 'void') lines.push(center('*** VOID ***', WIDTH));
  else if (ticket.kind === 'added') lines.push(center('*** ADDED ***', WIDTH));
  else lines.push(center('*** NEW ORDER ***', WIDTH));
  
  lines.push(center(`STATION: ${ticket.stationName.toUpperCase()}`, WIDTH));
  lines.push(DASHES);
  
  if (ticket.tokenNo) lines.push(`Token: ${ticket.tokenNo}`);
  if (ticket.orderType) lines.push(`Type:  ${ticket.orderType.toUpperCase()}`);
  if (ticket.tableName) lines.push(`Table: ${ticket.tableName}`);
  
  const formattedDate = ticket.createdAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' });
  lines.push(`Date:  ${formattedDate}`);
  
  if (ticket.promisedAt) {
    const promised = ticket.promisedAt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short' });
    lines.push(`Promised: ${promised}`);
  }
  
  lines.push(DASHES);
  lines.push(padRight('QTY ITEM', WIDTH));
  lines.push(DASHES);
  
  for (const l of ticket.lines) {
    const qtyStr = padLeft(Number(l.quantity).toString(), 3);
    const itemLines = l.name.match(/.{1,40}/g) || [];
    
    lines.push(`${qtyStr} ${itemLines[0]}`);
    for (let i = 1; i < itemLines.length; i++) {
      lines.push(`    ${itemLines[i]}`);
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
  }
  
  lines.push(DASHES);
  lines.push(`Server: ${ticket.serverName}`);
  lines.push(EQUALS);
  
  return lines.join('\n');
}

export function renderBill(doc: {
  businessName: string; locationName: string; address: string;
  docNo: string | null; tokenNo: string | null; docDate: Date;
  customerName: string | null; lines: Array<{ name: string; qty: string; price: string; total: string }>;
  subtotal: string; discount: string; tax: string; grandTotal: string;
  payments: Array<{ method: string; amount: string }>;
  change: string; footerText: string;
}): string {
  const WIDTH = 48;
  const DASHES = '-'.repeat(WIDTH);
  const EQUALS = '='.repeat(WIDTH);
  
  const lines: string[] = [];
  
  lines.push(center(doc.businessName, WIDTH));
  lines.push(center(doc.locationName, WIDTH));
  
  const addressLines = doc.address.match(/.{1,48}/g) || [];
  for (const line of addressLines) lines.push(center(line, WIDTH));
  
  lines.push(DASHES);
  
  if (doc.docNo) lines.push(`Bill No: ${doc.docNo}`);
  if (doc.tokenNo) lines.push(`Token:   ${doc.tokenNo}`);
  
  const formattedDate = doc.docDate.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' });
  lines.push(`Date:    ${formattedDate}`);
  
  if (doc.customerName) lines.push(`Guest:   ${doc.customerName}`);
  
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
  }
  
  lines.push(DASHES);
  
  lines.push(padRight('Subtotal:', 39) + padLeft(Number(doc.subtotal).toFixed(2), 9));
  if (Number(doc.discount) > 0) {
    lines.push(padRight('Discount:', 39) + padLeft('-' + Number(doc.discount).toFixed(2), 9));
  }
  if (Number(doc.tax) > 0) {
    lines.push(padRight('Tax:', 39) + padLeft(Number(doc.tax).toFixed(2), 9));
  }
  
  lines.push(EQUALS);
  lines.push(padRight('GRAND TOTAL:', 39) + padLeft(Number(doc.grandTotal).toFixed(2), 9));
  lines.push(EQUALS);
  
  if (doc.payments.length) {
    lines.push('PAYMENTS:');
    for (const p of doc.payments) {
      lines.push(padRight(`  ${p.method}:`, 39) + padLeft(Number(p.amount).toFixed(2), 9));
    }
  }
  
  if (Number(doc.change) > 0) {
    lines.push(padRight('CHANGE:', 39) + padLeft(Number(doc.change).toFixed(2), 9));
  }
  
  lines.push(DASHES);
  
  if (doc.footerText) {
    const fLines = doc.footerText.split('\n');
    for (const f of fLines) {
      const chunks = f.match(/.{1,48}/g) || [];
      for (const c of chunks) lines.push(center(c, WIDTH));
    }
  }
  
  lines.push(center('Thank You! Visit Again!', WIDTH));
  
  return lines.join('\n');
}
