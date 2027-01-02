import { payingBranch } from "@/lib/auth/locations";
import Link from "next/link";
import { taxWords } from "@/lib/tax-system";
import { notFound } from "next/navigation";
import { requirePermission, requireSession, can, canPayDues } from "@/lib/auth/session";
import { getContact } from "@/lib/services/contacts";
import { contactLedger, openDocsFor } from "@/lib/services/ledger";
import { contactDocuments, contactInsights, contactPayments, supplierStock, overdueDays } from "@/lib/services/contact-insights";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { getDb } from "@/lib/db/client";
import { Badge, Button, Card, Input, Keyed, KeyLine, LinkButton, RecordHeader, Segmented, Stat, STAT_STRIP } from "@/components/ui";
import { FilterSheet, type SheetItem } from "@/components/ui/phone";
import { MoneyBackActions, PagedLedger, SettleForm, ShareStatement } from "@/components/contacts/LedgerPanel";
import { contactStatementPage, contactStatementRows } from "@/lib/services/list-actions";
import { WalletCard } from "@/components/contacts/WalletCard";
import { WalletPanel } from "@/components/contacts/WalletPanel";
import { walletHistory } from "@/lib/services/wallet";
import { advanceVatOptions } from "@/lib/services/advance-post";
import { walletBalance, walletLocked } from "@/lib/services/customer-balance";
import { getInvestor, investorOfContact } from "@/lib/services/investors";
import { InvestorActivity } from "@/components/investments/InvestorActivity";
import { ActiveToggle, AutoOpen, ReminderButton, StatementExport } from "@/components/contacts/ContactActions";
import { fmt } from "@/components/documents/money";
import { DocCell, PaymentCell } from "@/components/documents/ListCells";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { businessCountry } from "@/lib/countries";
import { formatPhone } from "@/lib/phone";
import { CustomerRepairs } from "@/components/repairs/CustomerRepairs";
import { CustomerRentals } from "@/components/rentals/CustomerRentals";
import { ContactIdCard } from "@/components/rentals/ContactIdCard";
import { contactIdOf } from "@/lib/services/rental-desk";
import { companyLinkOrigin } from "@/lib/company-origin";
import { linkToken } from "@/lib/db/tenant";
import { LoyaltyTab } from "@/components/loyalty/LoyaltyTab";
import { loyaltyBalance } from "@/lib/services/loyalty";
import { fmtPts } from "@/lib/loyalty-config";

type Tab = "statement" | "sales" | "purchases" | "payments" | "wallet" | "loyalty" | "investment" | "returns" | "stock" | "notes";

/** modules/contacts.md — contact page: header with balance & credit, actions, tabs. `?as=` picks the side for "both". */
export default async function ContactDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params; const sp = await searchParams;
  const session = await requireSession();
  const home = businessCountry(session.business);
  const c = await getContact(session, Number(id));
  if (!c) notFound();
  const side = (str(sp, "as") || (c.kind === "supplier" ? "supplier" : "customer")) as "customer" | "supplier";
  // the permission follows what the contact IS (a supplier-only user opens supplier pages)
  await requirePermission(side === "supplier" || c.kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  // Statement period: the last month unless dates are picked or "All time" (?p=all) is chosen. Days on the shop's clock.
  const all = str(sp, "p") === "all", view = str(sp, "view") === "items" ? "items" : "summary";
  const [ty, tm, td] = new Intl.DateTimeFormat("en-CA", { timeZone: session.business!.timeZone ?? "Asia/Kolkata" }).format(new Date()).split("-").map(Number) as [number, number, number];
  const monthAgo = new Date(Date.UTC(ty, tm - 2, Math.min(td, new Date(Date.UTC(ty, tm - 1, 0)).getUTCDate()))).toISOString().slice(0, 10);
  const pickedFrom = str(sp, "from"), to = str(sp, "to");
  const lastMonth = !all && !pickedFrom && !to;
  const from = pickedFrom || (lastMonth ? monthAgo : "");
  const askedTab = (str(sp, "tab") || "statement") as Tab;
  const db = await getDb();
  const canLedger = can(session, "contact.view_ledger");
  const [ledger, o, open, ins, wallet] = await Promise.all([
    // the latest 100 entries; older ones load on "Load older". Opening, closing and the balance card are the period's
    canLedger ? contactLedger(db, c.id, side, { from, to, items: view === "items" && askedTab === "statement", page: { page: 1, size: 100 } }) : null,
    paymentSheetOptions(session, payingBranch(session)),
    openDocsFor(session, c.id, side === "customer" ? "sale" : "purchase"),
    contactInsights(session, c.id, side),
    !c.isDefault ? walletBalance(db, c.id, side).then(Number) : Promise.resolve(0),
  ]);
  // modules/investments.md: an investor's wallet has a part locked for investments
  const investor = side === "customer" && !c.isDefault && can(session, "investments.view") ? await investorOfContact(db, session.business!.id, c.id) : null;
  const sym = o.sym; const closing = ledger ? Number(ledger.closing) : 0;
  const link = linker(`/contacts/${c.id}`, { as: side, from: pickedFrom, to, p: all ? "all" : "", view, tab: askedTab }, { view: "summary", as: c.kind === "supplier" ? "supplier" : "customer", tab: "statement" });
  const money = (v: string | number | null) => v == null ? "—" : fmt(v, sym);
  const oldest = open[0] ?? null;
  const now = new Date().getTime(); // server component: rendered once per request
  const overdue = oldest ? (now - new Date(oldest.docDate).getTime()) / 86400000 > overdueDays(c.payTermNumber, c.payTermUnit) : false;
  const creditUsed = c.creditLimit && Number(c.creditLimit) > 0 ? Math.min(100, Math.max(0, (closing / Number(c.creditLimit)) * 100)) : null;
  const statementUrl = c.publicToken ? `${(await companyLinkOrigin(c.businessId)) ?? ""}/s/${linkToken(c.businessId, c.publicToken)}` : null;
  // each tab lists everyone's documents / money of this contact: shown only with the matching "view all" key
  const seeDocs = can(session, side === "customer" ? "sale.view_all" : "purchase.view_all");
  const seeReturns = can(session, side === "customer" ? "sale.return.view" : "purchase.return.view");
  const seePayments = can(session, "payment.view_all");
  const seeWallet = can(session, "contact.wallet_view") || canLedger;
  const seeStock = can(session, "product.view_purchase_price") && can(session, "stock.view");
  const seeLoyalty = side === "customer" && !c.isDefault && can(session, "loyalty.view");
  const points = seeLoyalty ? (await loyaltyBalance(db, session.business!.id, c.id)).toString() : null;
  const tabs: Array<{ value: Tab; label: string }> = [
    { value: "statement", label: "Statement" },
    ...(!seeDocs ? [] : side === "customer" ? [{ value: "sales" as Tab, label: `Sales (${ins.docs})` }] : [{ value: "purchases" as Tab, label: `Purchases (${ins.docs})` }]),
    ...(seePayments ? [{ value: "payments" as Tab, label: "Payments" }] : []),
    ...(!c.isDefault && seeWallet ? [{ value: "wallet" as Tab, label: `Wallet${wallet > 0.005 ? ` (${fmt(wallet, sym)})` : ""}` }] : []),
    // modules/loyalty.md §10: the customer's points (the module gates loyalty.view)
    ...(seeLoyalty ? [{ value: "loyalty" as Tab, label: `Loyalty${points != null && Number(points) !== 0 ? ` (${fmtPts(points)} pts)` : ""}` }] : []),
    ...(investor?.active ? [{ value: "investment" as Tab, label: "Investment" }] : []),
    ...(seeReturns ? [{ value: "returns" as Tab, label: "Returns" }] : []),
    ...(side === "supplier" && seeStock ? [{ value: "stock" as Tab, label: "Stock" }] : []),
    { value: "notes", label: "Notes" },
  ];
  const tab: Tab = tabs.some((x) => x.value === askedTab) ? askedTab : "statement"; // a tab typed into the URL follows the same rule

  const canEdit = can(session, side === "supplier" ? "contact.supplier.update" : "contact.customer.update");
  const canNewSale = side === "customer" && can(session, "pos.access") && !c.isDefault, canNewPurchase = side === "supplier" && can(session, "purchase.create");
  const canSettle = canPayDues(session, side === "supplier" ? "out" : "in") && !c.isDefault, canRemind = side === "customer" && can(session, "contact.send_reminder") && !c.isDefault && closing > 0.005; // the button only shows while something is due
  // phones: the statement's choices as one filter bar (docs/24 §4)
  const phoneFilters: SheetItem[] = [
    { k: "links", label: "Show", value: view, options: [{ value: "summary", label: "Bill wise", href: link({ view: "summary" }) }, { value: "items", label: "Item wise", href: link({ view: "items" }) }] },
    { k: "links", label: "Period", value: lastMonth ? "month" : all ? "all" : "custom", options: [{ value: "month", label: "Last month", href: link({ from: "", to: "", p: "" }) }, { value: "all", label: "All time", href: link({ from: "", to: "", p: "all" }) }] },
    { k: "field", label: "From", node: <Input type="date" name="from" defaultValue={from} aria-label="From" /> },
    { k: "field", label: "To", node: <Input type="date" name="to" defaultValue={to} aria-label="To" /> },
  ];
  return (
    <div>
      <AutoOpen when={str(sp, "pay") === "1"} selector="[data-settle-open]" />
      <RecordHeader backHref={side === "supplier" ? "/contacts/suppliers" : "/contacts/customers"} title={c.displayName} code={c.code ?? undefined}
        meta={<>{c.entityType === "business" && c.businessName && c.businessName !== c.displayName ? `${c.businessName} · ` : ""}{c.kind}{c.mobile ? ` · ${formatPhone(c.mobile, home)}` : ""}{c.email ? ` · ${c.email}` : ""}</>}
        pills={<>{c.isDefault && <Badge tone="blue">walk-in</Badge>}{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}<Badge>{c.gstType}</Badge>
          {closing > 0.005 && <Badge tone={overdue ? "red" : "amber"}>{side === "customer" ? "due" : "we owe"} {fmt(closing, sym)}{overdue ? " · overdue" : ""}</Badge>}
          {closing < -0.005 && <Badge tone="green">{fmt(-closing, sym)} {side === "customer" ? "credit" : "they owe us"}</Badge>}
          {c.whatsappOptOut && <Badge tone="neutral">no WhatsApp</Badge>}</>}
        actions={<>
          {canEdit && <Keyed k="E" label="edit"><LinkButton href={`/contacts/${c.id}/edit`} variant="primary" hotkey="F2" data-hotkey="new">Edit</LinkButton></Keyed>}
          {canNewSale && <Keyed k="N" label="new sale"><LinkButton href={`/pos?customer=${c.id}`} variant="money">New sale</LinkButton></Keyed>}
          {canNewPurchase && <Keyed k="N" label="new purchase"><LinkButton href={`/purchases/new?supplier=${c.id}`}>New purchase</LinkButton></Keyed>}
          {canSettle && <Keyed k="P" label={side === "customer" ? "receive payment" : "pay supplier"}><SettleForm contactId={c.id} name={c.displayName} kind={side} due={closing} methods={o.methods} accounts={o.accounts} sym={sym} /></Keyed>}
          {can(session, "payment.refund") && !c.isDefault && <MoneyBackActions contactId={c.id} name={c.displayName} side={side} held={Number(ins.heldForThem)} methods={o.methods} accounts={o.accounts} sym={sym} />}
          {canRemind && <Keyed k="R" label="send a reminder"><ReminderButton name={c.displayName} mobile={c.mobile} alternate={c.alternateNumber} due={closing} sym={sym} businessName={session.business!.name} oldest={oldest ? { docNo: oldest.docNo, date: oldest.docDate } : null} statementUrl={statementUrl} optOut={c.whatsappOptOut} /></Keyed>}
          {can(session, side === "supplier" ? "contact.supplier.update" : "contact.customer.deactivate") && !c.isDefault && <ActiveToggle id={c.id} name={c.displayName} isActive={c.isActive} />}
        </>} />
      <KeyLine keys={[canSettle && ["P", side === "customer" ? "receive payment" : "pay"], (canNewSale || canNewPurchase) && ["N", side === "customer" ? "new sale" : "new purchase"], canRemind && ["R", "reminder"], canEdit && ["E", "edit"], ["Esc", "back to the list"]]} />

      <div className={`mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4 ${STAT_STRIP}`}>
        {!canLedger ? <Stat label={side === "customer" ? "Balance due from customer" : "Balance we owe"} value="—" hint="needs contact.view_ledger" /> : <Stat label={side === "customer" ? "Balance due from customer" : "Balance we owe"} value={fmt(closing, sym)} tone={closing > 0.005 ? (overdue ? "red" : "amber") : "green"} hint={closing < -0.005 ? `${fmt(-closing, sym)} ${side === "customer" ? "advance on account" : "they owe us"}` : ins.openDocs ? `${ins.openDocs} open ${side === "customer" ? "invoice" : "bill"}${ins.openDocs === 1 ? "" : "s"}${oldest ? ` · oldest ${fmtDate(oldest.docDate)}` : ""}` : "all settled"} />}
        <Stat label={side === "customer" ? "Lifetime sales" : "Lifetime purchases"} value={fmt(ins.lifetime, sym)} hint={`${ins.docs} ${side === "customer" ? "invoice" : "bill"}${ins.docs === 1 ? "" : "s"}${Number(ins.returns) > 0 ? ` · ${fmt(ins.returns, sym)} returned` : ""}`} />
        <Stat label={side === "customer" ? "Last invoice" : "Last purchase"} value={ins.last ? fmt(ins.last.total ?? 0, sym) : "—"} hint={ins.last ? `${ins.last.docNo ?? ""} · ${fmtDate(ins.last.at)}` : "none yet"} />
        {c.creditLimit && Number(c.creditLimit) > 0 ? (
          <div className="block rounded-md border border-line bg-white px-4 py-3 shadow-[var(--shadow)]">
            <div className="text-[13.5px] text-ink-soft">Credit used</div>
            <div className={`mt-1 text-[22px] font-bold leading-none tabular-nums ${creditUsed! >= 100 ? "text-red-700" : creditUsed! >= 80 ? "text-accent-2" : "text-ink"}`}>{Math.round(creditUsed!)}%</div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-zebra"><div className={`h-full ${creditUsed! >= 100 ? "bg-red-600" : creditUsed! >= 80 ? "bg-[#5B8DEF]" : "bg-brand"}`} style={{ width: `${creditUsed}%` }} /></div>
            <div className="mt-1 text-[11px] text-ink-soft">{fmt(Math.max(closing, 0), sym)} of {fmt(c.creditLimit, sym)}{closing < Number(c.creditLimit) ? ` · ${fmt(Number(c.creditLimit) - Math.max(closing, 0), sym)} left` : " · limit reached"}</div>
          </div>
        ) : <Stat label="Avg. days to pay" value={ins.avgDaysToPay != null ? `${ins.avgDaysToPay}` : "—"} hint={c.payTermNumber ? `terms: ${c.payTermNumber} ${c.payTermUnit}` : "no pay terms set"} tone={ins.avgDaysToPay != null && ins.avgDaysToPay > overdueDays(c.payTermNumber, c.payTermUnit) ? "amber" : "neutral"} />}
      </div>

      <div className="grid gap-3 max-lg:grid-cols-[minmax(0,1fr)] lg:grid-cols-[1fr_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={tab} href={(v) => link({ tab: v })} options={tabs} />
            {c.kind === "both" && <Segmented value={side} href={(v) => link({ as: v, tab: "statement" })} options={[{ value: "customer", label: "As customer" }, { value: "supplier", label: "As supplier" }]} />}
            {tab === "statement" && ledger && <>
              <StatementExport contactId={c.id} from={from || null} to={to || null} items={view === "items"} rows={ledger.rows} opening={ledger.opening} closing={ledger.closing} name={c.displayName} kind={side}
                loadRows={ledger.rows.length < ledger.total ? contactStatementRows.bind(null, c.id, side, { from, to, items: view === "items" }) : undefined} />
            </>}
          </div>
          {tab === "statement" && ledger && (<>
            <div className="print:hidden sm:hidden"><FilterSheet items={phoneFilters} bar={`${lastMonth ? "Last month" : all ? "All time" : [from ? fmtDate(from) : "Start", to ? fmtDate(to) : "today"].join(" – ")} · ${view === "items" ? "Item wise" : "Bill wise"}`} /></div>
            <div className="flex flex-wrap items-center gap-2 max-sm:hidden print:hidden">
              <Segmented value={view} href={(v) => link({ view: v })} options={[{ value: "summary", label: "Bill wise" }, { value: "items", label: "Item wise" }]} />
              <form key={`${from}|${to}`} className="ml-auto flex flex-wrap items-center gap-1.5">
                <input type="hidden" name="as" value={side} /><input type="hidden" name="tab" value="statement" />{view === "items" && <input type="hidden" name="view" value="items" />}
                <Input type="date" name="from" defaultValue={from} className="!w-36" aria-label="From" /><Input type="date" name="to" defaultValue={to} className="!w-36" aria-label="To" /><Button type="submit" variant="secondary">Apply</Button>
              </form>
              <Segmented value={lastMonth ? "month" : all ? "all" : "custom"} href={(v) => link({ from: "", to: "", p: v === "all" ? "all" : "" })} options={[{ value: "month", label: "Last month" }, { value: "all", label: "All time" }]} />
            </div>
          </>)}

          {tab === "statement" && (ledger ? <>
            {(from || to) && <p className="text-[12px] text-ink-soft">{lastMonth ? "Showing the last month. " : ""}Everything before {from ? fmtDate(from) : "the start"} is folded into the opening balance{to ? "" : "; the closing balance is the full balance"}.</p>}
            <PagedLedger key={`${side}|${from}|${to}|${view}`} initial={ledger.rows} total={ledger.total} opening={ledger.opening} sym={sym} kind={side} items={view === "items"}
              load={contactStatementPage.bind(null, c.id, side, { from, to, items: view === "items" })} />
            <div className="flex justify-end gap-6 px-2 text-[12.5px]"><span className="text-ink-soft">Closing balance</span><span className={`font-semibold tabular-nums ${closing > 0.005 ? "text-accent-2" : ""}`}>{fmt(ledger.closing, sym)}</span></div>
          </> : <Card><p className="text-[12.5px] text-ink-soft">You do not have permission to view the statement.</p></Card>)}

          {(tab === "sales" || tab === "purchases") && <DocsTable session={session} contactId={c.id} type={tab === "sales" ? "sale" : "purchase"} sym={sym} />}
          {tab === "returns" && <DocsTable session={session} contactId={c.id} type={side === "customer" ? "sale_return" : "purchase_return"} sym={sym} />}
          {tab === "payments" && <PaymentsTable session={session} contactId={c.id} sym={sym} side={side} />}
          {tab === "wallet" && !c.isDefault && <WalletPanel canEdit={can(session, "payment.update")} side={side} contactId={c.id} name={c.displayName} balance={wallet} locked={side === "customer" ? Number(await walletLocked(db, c.id)) : 0} entries={await walletHistory(session, c.id, side)}
            methods={o.methods} accounts={o.accounts} sym={sym} canTopUp={canPayDues(session, side === "supplier" ? "out" : "in")} canWithdraw={can(session, "payment.refund")} vat={side === "customer" ? await advanceVatOptions(session) : null} />}
          {tab === "loyalty" && seeLoyalty && <LoyaltyTab session={session} contactId={c.id} name={c.displayName} member={Boolean(c.loyaltyMember)} />}
          {tab === "investment" && investor?.active && <InvestmentTab session={session} investorId={investor.id} />}
          {tab === "stock" && <StockTable session={session} contactId={c.id} sym={sym} />}
          {tab === "notes" && <Card><h2>Notes</h2>{c.notes ? <p className="whitespace-pre-wrap text-[13px]">{c.notes}</p> : <p className="text-[12.5px] text-ink-soft">No notes. Add them from Edit.</p>}<p className="mt-3 text-[11.5px] text-ink-soft">Document attachments (ID proof, agreements) need file storage, which is not set up yet.</p></Card>}
        </div>

        <div className="flex flex-col gap-3 print:hidden">
          {can(session, "contact.share_statement") && !c.isDefault && <Card><h2 id="share">Share statement</h2><p className="mb-2 text-[12px] text-ink-soft">A read-only link the {side} can open any time — no login needed. Shows their statement and current balance.</p><ShareStatement contactId={c.id} name={c.displayName} mobile={c.mobile} alternate={c.alternateNumber} token={c.publicToken ? linkToken(c.businessId, c.publicToken) : null} due={String(closing)} sym={sym} businessName={session.business!.name} /></Card>}
          {investor && (
            <Card>
              <h2>Investor</h2>
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-[12.5px]">
                <dt className="text-ink-soft">Locked for investments</dt><dd className="text-right font-semibold tabular-nums text-accent-2">{fmt(investor.locked, sym)}</dd>
                {Number(investor.invested) > 0 && <><dt className="text-ink-soft">In deals</dt><dd className="text-right tabular-nums">{fmt(investor.invested, sym)}</dd></>}
                <dt className="text-ink-soft">Free to spend</dt><dd className="text-right tabular-nums">{fmt(Math.max(0, wallet - Number(investor.locked) - Number(investor.invested)), sym)}</dd>
              </dl>
              <Link href={`/investments/investors/${investor.id}`} className="mt-2 inline-block text-[12.5px] text-brand hover:underline">Open investor →</Link>
            </Card>
          )}
          {!c.isDefault && (wallet > 0.005 || Number(ins.heldForThem) > 0.005) && (
            <WalletCard side={side} contactId={c.id} wallet={wallet} credit={Math.max(0, Number(ins.heldForThem) - wallet)} openBills={open.length}
              openDue={open.reduce((a, d) => a + Math.max(0, Number(d.grandTotal) - Number(d.paidTotal)), 0)} sym={sym} canPay={can(session, side === "supplier" ? "purchase.add_payment" : "sale.add_payment")} />
          )}
          {/* repair jobs of this customer (components/repairs/CustomerRepairs.tsx; nothing when the module is off) */}
          {!c.isDefault && <CustomerRepairs session={session} contactId={c.id} />}
          {/* rentals of this customer + their ID proof (components/rentals; nothing when the Rental module is off) */}
          {!c.isDefault && <CustomerRentals session={session} contactId={c.id} />}
          {!c.isDefault && side === "customer" && <Card><ContactIdCard contactId={c.id} value={await contactIdOf(db, session.business!.id, c.id)} canEdit={can(session, "contact.customer.update")} /></Card>}
          <Card><h2>Details</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
              <dt className="text-ink-soft">Mobile</dt><dd className="tabular-nums">{formatPhone(c.mobile, home)}{c.alternateNumber ? ` · ${formatPhone(c.alternateNumber, home)}` : ""}{c.landline ? ` · ${c.landline}` : ""}</dd>
              <dt className="text-ink-soft">Email</dt><dd>{c.email ?? "—"}</dd>
              <dt className="text-ink-soft">{taxWords(session.business).number}</dt><dd className="font-mono">{c.taxNumber ?? "—"}</dd>
              <dt className="text-ink-soft">Pay terms</dt><dd>{c.payTermNumber ? `${c.payTermNumber} ${c.payTermUnit}` : "—"}</dd>
              <dt className="text-ink-soft">Credit limit</dt><dd>{c.creditLimit ? fmt(c.creditLimit, sym) : "—"}</dd>
              <dt className="text-ink-soft">Opening</dt><dd>{money(c.openingBalance)} {Number(c.openingBalance) ? (c.openingBalanceType === "payable" ? "(we owe)" : "(they owe)") : ""}{c.openingDate ? ` · ${fmtDate(c.openingDate)}` : ""}</dd>
              {c.dob && <><dt className="text-ink-soft">Birthday</dt><dd>{fmtDate(c.dob)}</dd></>}
              <dt className="text-ink-soft">Added</dt><dd>{c.createdAt ? fmtDate(c.createdAt) : "—"}</dd>
            </dl>
          </Card>
          <Card><h2>Addresses</h2>{c.addresses.length === 0 ? <p className="text-[12px] text-ink-soft">No address saved.</p> : c.addresses.map((a) => <div key={a.id} className="mb-2 rounded-md border border-line-soft bg-zebra p-2 text-[12.5px]"><span className="font-semibold">{a.label}</span> · {[a.line1, a.line2, a.landmark, a.city, a.state, a.zipCode].filter(Boolean).join(", ") || "—"}{a.stateCode ? <span className="text-ink-soft"> · state {a.stateCode}</span> : null}</div>)}</Card>
          <Card><h2>More</h2><p className="text-[12px] text-ink-soft"><Link href={`/sales?q=${encodeURIComponent(c.mobile ?? c.displayName)}`} className="text-brand hover:underline">All sales</Link> · <Link href={`/purchases?q=${encodeURIComponent(c.displayName)}`} className="text-brand hover:underline">All purchases</Link></p></Card>
        </div>
      </div>
    </div>
  );
}


async function DocsTable({ session, contactId, type, sym }: { session: Awaited<ReturnType<typeof requireSession>>; contactId: number; type: "sale" | "purchase" | "sale_return" | "purchase_return"; sym: string }) {
  const rows = await contactDocuments(session, contactId, type);
  const href = type.startsWith("sale") ? "/sales/" : "/purchases/";
  const label = { sale: "invoices", purchase: "purchases", sale_return: "credit notes", purchase_return: "debit notes" }[type];
  const isReturn = type.endsWith("_return");
  const channel = (r: (typeof rows)[number]) => isReturn ? "return" as const : type === "purchase" ? undefined : r.lane_id ? "lanes" as const : r.sub_type === "pos" ? "pos" as const : "invoice" as const;
  return (
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr><th>{isReturn ? (type === "sale_return" ? "Credit note" : "Debit note") : type === "sale" ? "Invoice" : "Purchase"}</th><th>Items</th><th>Location</th><th className="num">Total</th><th className="num">{isReturn ? "Refund / credit" : "Payment"}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-href={isReturn && !r.parent_id ? undefined : `${href}${isReturn ? r.parent_id : r.id}`}>
              <td><DocCell no={r.doc_no ?? `#${r.id}`} href={isReturn && !r.parent_id ? null : `${href}${isReturn ? r.parent_id : r.id}`} date={r.doc_date} withTime={type === "sale"} channel={channel(r)} /></td>
              <td className="max-w-[320px] truncate text-ink-soft" title={r.items ?? r.notes ?? ""}>{r.items ?? (isReturn && !r.parent_id ? <><Badge>money only</Badge> {r.notes}</> : "—")}</td>
              <td className="text-ink-soft">{r.location ?? "—"}</td>
              <td className="num font-semibold tabular-nums">{fmt(r.grand_total, sym)}</td>
              <td className="num"><PaymentCell total={r.grand_total} paid={r.paid_total} sym={sym} kind={isReturn ? "return" : type === "sale" ? "sale" : "purchase"} status={r.status === "cancelled" ? "cancelled" : undefined} cancelledLabel={r.merged_into ? `Merged → ${r.merged_into}` : undefined} /></td>
            </tr>))}
          {rows.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-ink-soft">No {label} yet.</td></tr>}
        </tbody>
      </table>
      {rows.length >= 50 && <p className="px-3 py-2 text-[11.5px] text-ink-soft">Showing the latest 50 — use the {type.startsWith("sale") ? "Sales" : "Purchases"} list for the full history.</p>}
    </div>
  );
}

async function PaymentsTable({ session, contactId, sym, side }: { session: Awaited<ReturnType<typeof requireSession>>; contactId: number; sym: string; side: "customer" | "supplier" }) {
  const rows = await contactPayments(session, contactId);
  const inbound = side === "customer" ? "in" : "out";
  return (
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr><th>Payment</th><th>Method</th><th>Settled against</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {rows.map((p) => { const plus = p.direction === inbound && !p.is_refund; const extra = [p.reference_no ? `Ref ${p.reference_no}` : null, p.note].filter(Boolean).join(" · "); return (
            <tr key={p.id}>
              <td>
                <div className="flex items-center gap-1.5 whitespace-nowrap"><span className="tabular-nums">{fmtDateTime(p.paid_at)}</span>{p.is_refund ? <Badge tone="amber">refund</Badge> : p.direction === inbound ? <Badge tone="green">{side === "customer" ? "received" : "paid"}</Badge> : <Badge tone="amber">{side === "customer" ? "paid out" : "received"}</Badge>}</div>
                {extra && <div className="max-w-[320px] truncate text-[11.5px] text-ink-soft" title={extra}>{extra}</div>}
              </td>
              <td><div className="text-[12.5px]">{p.method ?? "—"}</div>{p.account && <div className="text-[11.5px] text-ink-soft">{p.account}</div>}</td>
              <td className="font-mono text-[12px]">{p.docs ?? <span className="font-sans text-ink-soft" title={p.is_refund ? "taken off the advance" : "not set against any document yet"}>{p.is_refund ? "from advance" : "advance (not set against a bill)"}</span>}</td>
              <td className="num">
                <div className={`whitespace-nowrap font-semibold tabular-nums ${plus ? "text-accent" : "text-accent-2"}`}>{plus ? "+" : "−"}{fmt(p.amount, sym)}</div>
                {Number(p.unallocated) > 0.005 && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">{fmt(p.unallocated, sym)} unallocated</div>}
              </td>
            </tr>); })}
          {rows.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-ink-soft">No payments yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

async function StockTable({ session, contactId, sym }: { session: Awaited<ReturnType<typeof requireSession>>; contactId: number; sym: string }) {
  const rows = await supplierStock(session, contactId);
  const total = rows.reduce((a, r) => a + Number(r.value), 0);
  return (
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr><th>Product</th><th>SKU</th><th className="num">Qty bought</th><th className="num">Value (ex tax)</th><th className="num">Last cost</th><th>Last bought</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="font-medium">{r.product}{r.variation !== "DEFAULT" ? <span className="text-ink-soft"> - {r.variation}</span> : null}</td>
              <td className="font-mono text-[12px]">{r.sku ?? "—"}</td>
              <td className="num tabular-nums">{Number(r.qty)} {r.unit ?? ""}</td>
              <td className="num tabular-nums">{fmt(r.value, sym)}</td>
              <td className="num tabular-nums">{r.last_cost ? fmt(r.last_cost, sym) : "—"}</td>
              <td className="tabular-nums">{r.last_at ? fmtDate(r.last_at) : "—"}</td>
            </tr>))}
          {rows.length === 0 ? <tr><td colSpan={6} className="py-6 text-center text-ink-soft">Nothing received from this supplier yet.</td></tr>
            : <tr><td colSpan={3} className="font-semibold text-ink-soft">Total</td><td className="num font-semibold tabular-nums">{fmt(total, sym)}</td><td colSpan={2} /></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** modules/investments.md — the Investment tab: the contact's deals and investment history (only once they invested). */
async function InvestmentTab({ session, investorId }: { session: Awaited<ReturnType<typeof requireSession>>; investorId: number }) {
  const inv = await getInvestor(await getDb(), session, investorId);
  if (!inv) return null;
  return (<div className="flex flex-col gap-3">
    <InvestorActivity session={session} inv={inv} />
    <Link href={`/investments/investors/${inv.id}`} className="text-[12.5px] text-brand hover:underline">Open investor →</Link>
  </div>);
}
