import { notFound } from "next/navigation";
import { fmt } from "@/components/documents/money";
import { CopyUpi, StatementToolbar } from "@/components/contacts/PublicStatementActions";
import { ContactShopCard, ShopHeader } from "@/components/public/PublicShop";
import { publicShop, publicUpi, saleByPublicId, usedBuyByPublicId } from "@/lib/services/public-docs";
import { PUBLIC_TOKEN_RE, businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { getDb } from "@/lib/db/client";
import { MARGIN_SCHEME_NOTE, usedInvoiceInfo } from "@/lib/services/used-devices";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { serialNote } from "@/lib/serials";
import { taxWords } from "@/lib/tax-system";

/**
 * Shared invoice (no login) — the link the "Share invoice" action sends over WhatsApp. `publicId` is the document's
 * ULID (80 random bits), the same strength as the statement link. Read-only: items, totals, what is paid and due, a
 * Pay via UPI button while something is due, and how to reach the shop. Phone first, prints as a clean A4/letter page.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Invoice", robots: { index: false, follow: false } };

async function SharedInvoicePage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  if (!PUBLIC_TOKEN_RE.test(publicId)) notFound();
  const inv = await saleByPublicId(publicId);
  if (!inv) return UsedBuySlip(publicId);
  const { doc: d, business: b, customer, lines, payments } = inv;
  const [shop, upiId, used] = await Promise.all([publicShop(b.id, { locationId: d.locationId, contactId: d.contactId }), publicUpi(b.id, d.locationId), getDb().then((db) => usedInvoiceInfo(db, b.id, d.id))]);

  const tz = b.timeZone ?? "Asia/Kolkata";
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric" });
  const stamp = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const sym = b.currencySymbol ?? "₹";
  const cancelled = d.status === "cancelled";
  const due = Math.max(Number(d.grandTotal) - Number(d.paidTotal), 0);
  const state = cancelled ? "cancelled" : due > 0.005 ? "due" : "paid";
  const HERO = { cancelled: "from-[#b91c1c] to-[#7f1d1d]", due: "from-[#b45309] to-[#92400e]", paid: "from-[#15803d] to-[#166534]" }[state];
  const docNo = d.docNo ?? `#${d.id}`;
  const upiUrl = state === "due" && upiId ? `upi://pay?${new URLSearchParams({ pa: upiId, pn: b.name, am: due.toFixed(2), cu: b.currencyCode ?? "INR", tn: `${docNo} - ${b.name}` }).toString()}` : null;
  const waText = `Hello ${b.name}, about invoice ${docNo}`;
  const qty = (v: string | number) => Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  const returned = lines.some((l) => Number(l.quantityReturned) > 0);

  return (
    <div className="mx-auto max-w-3xl sm:px-4 print:max-w-none print:px-0">
      <article className="-mt-4 overflow-hidden bg-white shadow-[var(--shadow)] sm:mt-0 sm:rounded-2xl sm:border sm:border-line print:rounded-none print:border-0 print:shadow-none">
        <ShopHeader business={b} shop={shop} waText={waText} />

        {/* Invoice summary */}
        <section className={`bg-gradient-to-br ${HERO} px-4 pb-5 pt-4 text-white sm:px-6 print:bg-none print:text-ink`}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-[.12em] text-white/75 print:text-ink-soft">Tax invoice</div>
              <div className="font-mono text-[15px] font-semibold">{docNo}</div>
              <div className="text-[12px] text-white/75 print:text-ink-soft">{day.format(new Date(d.docDate))}</div>
            </div>
            <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider print:border print:border-line">
              {state === "cancelled" ? "Cancelled" : state === "due" ? (Number(d.paidTotal) > 0.005 ? "Part paid" : "Unpaid") : "Paid"}
            </span>
          </div>
          <div className="mt-5 text-[12px] font-medium text-white/80 print:text-ink-soft">{state === "due" ? "Balance due" : state === "paid" ? "Invoice total · paid in full" : "This invoice was cancelled"}</div>
          <div className={`text-[38px] font-bold leading-tight tracking-tight tabular-nums sm:text-[44px] ${cancelled ? "line-through decoration-2" : ""}`}>{fmt(state === "due" ? due : d.grandTotal, sym)}</div>
          {state === "due" && <div className="text-[12px] text-white/75 print:text-ink-soft">of {fmt(d.grandTotal, sym)}{Number(d.paidTotal) > 0.005 ? ` · ${fmt(d.paidTotal, sym)} paid` : ""}{d.dueDate ? ` · due by ${day.format(new Date(`${d.dueDate}T12:00:00Z`))}` : ""}</div>}
          {upiUrl && (
            <div className="mt-4 print:hidden">
              <a href={upiUrl} className="flex h-12 w-full items-center justify-center rounded-xl bg-white text-[15px] font-bold text-[#92400e] shadow-sm hover:bg-white/95 sm:w-auto sm:px-8">Pay {fmt(due, sym)} via UPI</a>
              <div className="mt-2 flex flex-wrap items-center gap-1 text-[12px] text-white/80">Or pay to UPI ID <CopyUpi upiId={upiId!} /></div>
            </div>
          )}
        </section>

        <div className="px-4 py-4 sm:px-6">
          {/* Parties */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Billed to</div>
              {customer ? (<>
                <div className="text-[14px] font-semibold">{customer.displayName}</div>
                {customer.mobile && <div className="text-[12.5px] tabular-nums text-ink-soft">{showPhone(customer.mobile, businessCountry(b))}</div>}
                {customer.taxNumber && <div className="text-[12px] text-ink-soft">GSTIN {customer.taxNumber}</div>}
              </>) : <div className="text-[14px] font-semibold">Walk-in customer</div>}
            </div>
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">From</div>
              <div className="text-[14px] font-semibold">{b.name}{shop?.name && shop.name !== b.name ? <span className="font-normal text-ink-soft"> · {shop.name}</span> : null}</div>
              {shop?.address && <div className="text-[12px] leading-snug text-ink-soft">{shop.address}</div>}
              {b.taxNumber1 && <div className="text-[12px] text-ink-soft">{b.taxLabel1 || taxWords(b).number} {b.taxNumber1}</div>}
            </div>
          </div>

          {/* Items */}
          <div className="mb-2 mt-5 flex items-baseline justify-between"><h2 className="text-[14px] font-bold">Items</h2><span className="text-[12px] text-ink-soft">{lines.length} item{lines.length === 1 ? "" : "s"}</span></div>
          <ul className="divide-y divide-line-soft rounded-xl border border-line sm:hidden print:hidden">
            {lines.map((l) => (
              <li key={l.id} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold">{l.name}{l.variation ? <span className="font-normal text-ink-soft"> - {l.variation}</span> : null}</div>
                  {l.note && <div className="whitespace-pre-wrap text-[12px] text-ink-soft">{l.note}</div>}{serialNote(l.serialNumbers) && <div className="break-all font-mono text-[11.5px] text-ink-soft">{serialNote(l.serialNumbers)}</div>}<div className="text-[12px] tabular-nums text-ink-soft">{qty(l.quantity)}{l.unit ? ` ${l.unit}` : ""} × {fmt(l.unitPriceInc, sym)}</div>
                  {Number(l.quantityReturned) > 0 && <div className="text-[11.5px] text-amber-700">{qty(l.quantityReturned)} returned</div>}
                </div>
                <div className="shrink-0 text-[14px] font-bold tabular-nums">{fmt(l.lineTotal, sym)}</div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-hidden rounded-xl border border-line sm:block print:block print:rounded-none">
            <table className="w-full text-[13px]">
              <thead><tr className="bg-zebra text-left text-[11px] uppercase tracking-wider text-ink-soft"><th className="w-8 px-3 py-2 font-semibold">#</th><th className="px-3 py-2 font-semibold">Item</th><th className="px-3 py-2 font-semibold">HSN</th><th className="px-3 py-2 text-right font-semibold">Qty</th><th className="px-3 py-2 text-right font-semibold">Rate</th><th className="px-3 py-2 text-right font-semibold">Amount</th></tr></thead>
              <tbody className="divide-y divide-line-soft">
                {lines.map((l, i) => (
                  <tr key={l.id} className="break-inside-avoid">
                    <td className="px-3 py-2 text-ink-soft">{i + 1}</td>
                    <td className="px-3 py-2"><span className="font-medium">{l.name}</span>{l.variation ? <span className="text-ink-soft"> - {l.variation}</span> : null}{l.note && <div className="whitespace-pre-wrap text-[12px] text-ink-soft">{l.note}</div>}{serialNote(l.serialNumbers) && <div className="break-all font-mono text-[11.5px] text-ink-soft">{serialNote(l.serialNumbers)}</div>}{Number(l.quantityReturned) > 0 && <div className="text-[11.5px] text-amber-700">{qty(l.quantityReturned)} returned</div>}</td>
                    <td className="px-3 py-2 font-mono text-[12px] text-ink-soft">{l.hsn ?? "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{qty(l.quantity)}{l.unit ? ` ${l.unit}` : ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(l.unitPriceInc, sym)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmt(l.lineTotal, sym)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals + payments */}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="order-2 sm:order-1">
              {payments.length > 0 && (<>
                <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Payments received</h3>
                <ul className="divide-y divide-line-soft rounded-xl border border-line text-[12.5px]">
                  {payments.map((p, i) => <li key={i} className="flex justify-between gap-2 px-3 py-2"><span>{p.method ?? "Payment"} <span className="text-ink-soft">· {day.format(new Date(p.paidAt))}</span></span><span className="font-semibold tabular-nums text-green-700">{fmt(p.amount, sym)}</span></li>)}
                </ul>
              </>)}
              {returned && <p className="mt-2 text-[12px] text-ink-soft">Some items were returned; any credit is shown on your account statement.</p>}
            </div>
            <dl className="order-1 space-y-1 rounded-xl bg-zebra px-4 py-3 text-[13px] sm:order-2">
              <div className="flex justify-between"><dt className="text-ink-soft">Subtotal</dt><dd className="tabular-nums">{fmt(d.subtotal, sym)}</dd></div>
              {Number(d.discountAmount) > 0.005 && <div className="flex justify-between"><dt className="text-ink-soft">Discount</dt><dd className="tabular-nums">−{fmt(d.discountAmount, sym)}</dd></div>}
              {Math.abs(Number(d.roundOff)) >= 0.005 && <div className="flex justify-between"><dt className="text-ink-soft">Round off</dt><dd className="tabular-nums">{fmt(d.roundOff, sym)}</dd></div>}
              <div className="flex justify-between border-t border-line pt-1.5 text-[15px] font-bold"><dt>Total</dt><dd className="tabular-nums">{fmt(d.grandTotal, sym)}</dd></div>
              {(used?.hasMargin ? used.otherTax : d.taxBreakup).map((t) => <div key={`${t.component}${t.rate}`} className="flex justify-between text-[12px] text-ink-soft"><dt>{t.component} {t.rate}% (incl.)</dt><dd className="tabular-nums">{fmt(t.amount, sym)}</dd></div>)}
              {used?.hasMargin && <p className="pt-1 text-[11px] leading-snug text-ink-soft">{MARGIN_SCHEME_NOTE}</p>}
              {Number(d.paidTotal) > 0.005 && <div className="flex justify-between"><dt className="text-ink-soft">Paid</dt><dd className="tabular-nums text-green-700">{fmt(d.paidTotal, sym)}</dd></div>}
              {!cancelled && <div className={`flex justify-between font-bold ${due > 0.005 ? "text-amber-700" : "text-green-700"}`}><dt>Balance due</dt><dd className="tabular-nums">{fmt(due, sym)}</dd></div>}
            </dl>
          </div>

          <ContactShopCard businessName={b.name} shop={shop} waText={waText} countryId={b.countryId} />
          <div className="mt-4"><StatementToolbar title={`Invoice ${docNo} — ${b.name}`} /></div>
          <p className="mt-4 text-center text-[11px] leading-relaxed text-ink-soft">
            Invoice from {b.name}, shared {stamp.format(new Date())}. Payment status is live.<br className="hidden sm:inline" /> Questions about this bill? Contact {b.name}{shop?.mobile ? ` on ${shop.mobile}` : ""}.
          </p>
        </div>
      </article>
    </div>
  );
}

/** A used phone's buy slip, the seller's copy (modules/used-devices.md §3 "Share slip"): same link shape, no login. */
async function UsedBuySlip(publicId: string) {
  const buy = await usedBuyByPublicId(publicId);
  if (!buy) notFound();
  const { doc: d, business: b, phone } = buy;
  const shop = await publicShop(b.id, { locationId: d.locationId, contactId: null });
  const tz = b.timeZone ?? "Asia/Kolkata";
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "2-digit", month: "short", year: "numeric" });
  const sym = b.currencySymbol ?? "₹";
  const cancelled = d.status === "cancelled";
  const due = Math.max(Number(d.grandTotal) - Number(d.paidTotal), 0);
  const docNo = d.docNo ?? `#${d.id}`;
  const row = (k: string, v: string | null | undefined, mono?: boolean) => v ? <div className="flex justify-between gap-3 border-b border-line-soft py-1.5"><dt className="text-ink-soft">{k}</dt><dd className={`text-right font-semibold ${mono ? "font-mono" : ""}`}>{v}</dd></div> : null;
  return (
    <div className="mx-auto max-w-xl sm:px-4 print:max-w-none print:px-0">
      <article className="-mt-4 overflow-hidden bg-white shadow-[var(--shadow)] sm:mt-0 sm:rounded-2xl sm:border sm:border-line print:rounded-none print:border-0 print:shadow-none">
        <ShopHeader business={b} shop={shop} waText={`Hello ${b.name}, about buy slip ${docNo}`} />
        <section className="bg-gradient-to-br from-[#1d4ed8] to-[#1e3a8a] px-4 pb-5 pt-4 text-white sm:px-6 print:bg-none print:text-ink">
          <div className="text-[11px] font-semibold uppercase tracking-[.12em] text-white/75 print:text-ink-soft">Used device buy slip</div>
          <div className="font-mono text-[15px] font-semibold">{docNo}</div>
          <div className="text-[12px] text-white/75 print:text-ink-soft">{day.format(new Date(d.docDate))}{cancelled ? " · cancelled" : ""}</div>
          <div className="mt-4 text-[12px] text-white/80 print:text-ink-soft">Price paid for your phone</div>
          <div className="text-[28px] font-bold tabular-nums">{fmt(d.grandTotal, sym)}</div>
        </section>
        <div className="px-4 py-4 sm:px-6">
          <dl className="text-[13.5px]">
            {row("Seller", buy.sellerName)}
            {row("Phone", phone ? [phone.brand, phone.model, phone.storage, phone.colour].filter(Boolean).join(" ") : null)}
            {row("IMEI 1", phone?.imei, true)}
            {row("IMEI 2", phone?.imei2, true)}
            {row("Battery health", phone?.battery != null ? `${phone.battery}%` : null)}
            {row("Grade", phone?.grade)}
            {!cancelled && row("Paid to you", fmt(d.paidTotal, sym))}
            {!cancelled && due > 0.005 && row("Still to be paid to you", fmt(due, sym))}
          </dl>
          <ContactShopCard businessName={b.name} shop={shop} waText={`Hello ${b.name}, about buy slip ${docNo}`} countryId={b.countryId} />
          <p className="mt-4 text-center text-[11px] leading-relaxed text-ink-soft">Your copy of the buy slip from {b.name}. Payment status is live.</p>
        </div>
      </article>
    </div>
  );
}

/** The link carries its business (`<id>-…`): render against that business's database (docs/20 §2). */
export default async function SharedInvoice(props: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await props.params;
  return withBusiness(businessOfPublicToken(publicId), () => SharedInvoicePage(props));
}
