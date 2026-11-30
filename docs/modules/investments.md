# Investments (optional module `investments`)

Contacts put money with the shop; the shop uses it to buy stock; when that stock sells, the investor gets their money
back plus a share of the profit. **All five phases are built**; §Permissions and §Accounting say who sees what and how
it reaches the books.

## Words

- **Investor** — a contact (customer or both) with an investor profile: default profit % and status.
- **Wallet** — the contact's existing wallet (modules/contacts.md §Wallet): advances received and not used. Adding funds
  is the wallet **top-up** (a real payment into a cash / bank account); taking money out is the wallet **withdraw**.
- **Locked** — part of the wallet kept for investments. Locked money cannot be spent on the investor's own bills
  (POS, invoices, rental advances, "pay open bills from wallet") or withdrawn. Unlocked money works as today: the
  investor may use it at the shop or leave it.
- **Free** = wallet − locked (never below 0). Spending and withdrawing are capped at it.
- **In deals** (Phase 2) — wallet money put into a purchase. It leaves the wallet but stays the investor's.

## Phase 1 — investors and locking (built)

- `investors` (business_id, contact_id unique, default_share_pct, status `active|paused`, locked_amount, note,
  created_by, timestamps) and `investor_entries` — the investor's own append-only log, the start of the investment
  statement: `lock`, `unlock` (Phase 2 adds `invest`, `capital_return`, `profit`, `loss`). Each entry keeps
  `locked_after`.
- Lock: amount > 0, never more than the free wallet. Unlock: never more than is locked. Both need `investments.lock`,
  a row lock on the investor, and write an entry + an audit event. "Lock all" fills the free wallet.
- `customer-balance.ts`: `walletLocked` / `spendableWallet`. `spendWallet` (every "pay from wallet" path), the sale's
  wallet amount, the rental advance, the payment-sheet wallet (`customerWallet`) and wallet withdraw use the free
  amount. Editing a wallet entry is refused if it would leave the wallet below the locked amount.
- Screens: **Investments › Investors** (list: wallet, locked, free, default %, status) and the investor page (profile,
  Lock / Unlock, lock history, the wallet panel to add funds / withdraw). **Add funds on the investor page locks the
  money as it comes in** (one transaction: the wallet top-up payment + a `lock` entry; needs `investments.lock`,
  otherwise the funds are added unlocked). Add funds on the contact page leaves it free. The contact page shows "Locked … · Free …"
  under the wallet for an investor.
- Permissions: see §Permissions.

## Statements (agreed)

- **Contact statement** (changed 2026-11-30, the owner's call): money kept for investments can't pay the customer's
  own bills, so it leaves the statement. A lock is a line **Moved to investments (locked)** (Billed side); an unlock
  **Back from investments (unlocked)** (Received side). A deal paid from free money moves that part out (· deal no), and
  capital coming back to free money moves it in again; money a deal takes from what was locked, or returns to locked,
  makes no line. So the closing balance — and the contact page's Balance due, the credit badge, reminders and Receive
  payment — is what the customer owes or may spend: a top-up locked on the investor page nets to 0, and a credit bill
  after it shows as owed. Profit paid into the wallet shows as its payment. (`ledger.ts contactLedger`, from each
  `investor_entries` row's change in locked + in deals.) The wallet panel still shows the whole wallet with
  "… kept for investments · … free".
- **Investment statement** (Phase 4) shows everything else: deposits into deals, capital returned, each deal's
  purchase, product, quantity, cost, share %, sales from that stock, profit and the investor's / owner's cut.

## Phase 2 — "Pay with investors" on a purchase (built)

- On a purchase that still owes the supplier, **Pay with investors** (permission `investments.invest` + `purchase.add_payment`)
  opens a modal: add active investors who have money (wallet − already in deals), amount each (pre-filled up to what
  they have and what is owed), profit % (their default, changeable for this deal), how the investors' money is held
  (payment method + account), and optionally "pay the rest now" from the business's own money. Paid on date, note.
- `investment_deals` (deal_no `IVT-yy-0001` from `nextNumber`, purchase_id — one live deal per purchase, investor_total,
  payment_id, status `open|settled|cancelled`) and `investment_stakes` (deal, investor, amount, share_pct, from_locked).
- Money: the investors' part is one ordinary supplier payment from the chosen account (their money is already there,
  it came in as wallet top-ups); the rest is a second payment. No payment touches the investor: their wallet total and
  contact statement do not change. `investors.invested_amount` goes up; the amount comes out of `locked_amount` first
  (`from_locked`), then the free part. Locked + in deals is not spendable (`walletLocked` returns both).
- Batches: the purchase's stock layers (`stock_layers.source_document_id`) carry the stakes as amount / purchase total —
  no separate table. Ordered-then-received purchases get their layers on receipt, so this holds for them too.
- Investor entries `invest` / `capital_return` (with `deal_id`) — the start of the investment statement.
- Guards: every item on the purchase must track stock (custom / service lines aside) — otherwise its sales never reach a batch and the deal could only settle at 0; the investors' payment can't be removed on its own (Undo investment instead); editing an ordered purchase
  can't take its total below the investors' part; cancelling needs the payments removed first, so the deal is undone
  first.
- **Undo investment** (on the purchase): only while none of the purchase's stock has gone out (sold or sent back). The
  investors' payment is removed (owed to the supplier again), each stake returns — `from_locked` back to locked, the rest
  free — and the deal is `cancelled`. A new deal may then be made.
- Screens: the purchase shows "Paid by investors" (deal no, each investor's amount, stake %, profit %) and tags the
  payment; the investor page shows In deals, a Deals table and the History with Invested / Came back; the investor list
  and the contact's Investor card show In deals.
- **Buy stock** (new purchase) offers **Investor** as a fourth way of paying (same two permissions, module on):
  pick investors, amounts and profit %, and the rest either left owing or paid now from the business's money.
- **No account to pick for the investors' part**: their money came into an account when it was received, so it is paid
  from there — per investor, the method + account holding most of their money now (money in, less refunds, less what
  open deals already paid out of it); with several investors, the one holding most of what they put in
  (`heldInByContact`). The screen says "Paid from … — where their money came in". Only when none is known (money that
  never came in through an account) is it picked by hand. The purchase and the deal are saved in one transaction (`createPurchase` → `payWithInvestorsTx`,
  paid on the purchase date).
- Not offered on the counter's quick Buy stock (open question 6).

## Phase 3 — profit when the stock sells, and settlement (built)

- **Profit is worked out live** from the purchase's batches: every final sale line records the units it took from each
  batch (`stock_layer_allocations`), so per deal (`dealMoney`):
  units sold = allocated − returned, cost = units × the batch's unit cost, sales = the line's net price (after the line
  and bill discount, before tax — the same net as the profit report) × units. Returns (`qty_returned`) and cancelled
  bills (their allocations go) correct it by themselves; nothing is stored per sale.
- **Select batch on a bill** (built 2026-11-30, `sale.choose_batch`): on the Sale form and the POS cart, an item with
  more than one batch at the bill's location shows a batch list under the line — purchase no., supplier, date, qty left,
  cost (only with `product.view_purchase_price`) and "investors IVT-…" for a batch bought in an open deal (tinted amber
  when picked). Picking it sells from that batch, so the sale and its profit go on that deal; left alone it is oldest
  first. A picked batch never spills into another batch or below zero ("That batch has only N left"); the line keeps
  `document_lines.layer_id`, so editing the bill sells from it again. Not on parked bills (picked again when finished).
- Split: stake = the investor's amount ÷ the purchase total; investor's cut = max(profit, 0) × stake × their profit %,
  to 2 places; the shop gets the rest (and the whole of a loss — investors don't share losses, question 1).
- Example: 1,000 × 30 = 30,000; investor A 20,000 (66.67%) at 40%; sold at 40 → profit 10,000; A's share of profit
  6,666.67 × 40% = **2,666.67**; owner 3,333.33 + 4,000 = **7,333.33**.
- **Settle** (on the purchase, permission `investments.settle`): when everything is sold ("ready to settle") or any time
  ("Settle now" — the unsold stock becomes the shop's at cost and its later sales are the shop's, question 3). One
  transaction, refused in a closed period:
  - each stake's money comes back (`from_locked` back to locked, the rest free; entry `capital_return`, "… settled");
  - each investor's cut is booked as an **expense** under the category "Investors' profit share" (created on first use,
    `meta.investmentDealId`), paid from the account that holds the investors' money, and the same amount goes **into
    the investor's wallet** as a payment in on that account (`ref_type 'investment_deal'`, note "Investment profit —
    IVT…"). The account nets to nothing, the P&L shows the cost, and the contact statement shows one profit line
    (entry `profit`);
  - the deal becomes `settled` with its figures frozen (units, cost, sales, profit, owner's share; each stake's profit).
- **Per investor, what happens to their money** (2026-11-30, the owner's call) — chosen in the Settle window for each
  investor:
  - **Keep in wallet** (default): capital back to locked as it was, ready for the next deal; profit free in the wallet.
  - **Keep in wallet, free**: capital and profit both free to spend.
  - **Pay to them now** (needs `payment.refund`): capital + profit handed over from an account (method and account
    picked in the window, not "credit"). One payment out (refund, `ref_type 'investment_deal'`, note "Investment
    return paid — IVT… · capital X + profit Y") and an entry `payout` (migration 0073); their wallet and locked go to 0
    for this deal's money.
- **Where to settle**: the Investments page's Open deals (Settle column), the investor page's Deals card, the contact's
  Investment tab, and still the purchase's "Paid by investors" card. All use the same window.
- **On the contact statement** a settlement reads, in this order: **Investment return · IVT… (capital)** (Received),
  **Investment profit — IVT…** (Received), and when paid out **Investment return paid — IVT… · capital + profit**
  (Billed), so a paid-out investor closes at 0 for that deal. The entries are written ms apart and the running
  figures follow entry order (id), so a settlement dated earlier than when it was entered still reads right.
- Guards: a deal settles once; the profit expense can't be cancelled and the profit wallet line can't be edited.
- The Investments page lists the open deals and, under them, the last 20 settled deals (sold, profit, to investors);
  every deal is in Reports › Investments › Deals.
- Screens: the purchase's "Paid by investors" card shows sold / sales / cost / profit / the shop's share and each
  investor's profit (so far, then paid) and the Settle button; the investor page's Deals table shows their profit.
- Limits (to revisit): no undo of a settlement; returns after settlement are the shop's; a stock transfer makes new
  batches at the other location, which the deal no longer follows; a purchase return does not reduce the stakes.

## Investor screens (2026-11-30)

- The **investor page** shows only investment things: the Money card (with Add funds — locked straight away — and Pay
  out), Deals (with Settle for open ones) and Investment history (lock, invest, came back, profit, paid out). The wallet
  panel and wallet history stay on the contact page.
- The **contact page** has an **Investment** tab (the same Deals and history, and "Open investor →"), shown only for a
  contact who has made at least one investment (a lock or a deal). (`components/investments/InvestorActivity.tsx`.)

## Phase 4 — investment portal (built)

- **Investments dashboard** (`/investments`, `investments.dashboard`): investors' money with us, locked, in deals, free,
  unsold stock bought with their money (at cost), profit to date with the investors' and the shop's share and what is
  already paid; the open deals and the investors. Each part shows only with its own key.
- **Investment reports** (`/reports/investments`, `investments.reports`; print, CSV and the AI assistant come with the
  report screen): **Deals** (every deal, its purchase, products, investors and stakes, sold / left / unsold value,
  sales, cost, profit, investors' and shop's share; open or settled), **Products** (the stock bought with investors'
  money, by product; a settled deal counts sales up to its settlement), **Investors** (money with us, locked, in deals,
  free, deals, profit paid and so far), **Shop's earnings** (deals settled in the dates chosen).
- **Investment statement** (`/reports/investment-statement`, `investments.statement`): one investor — every lock,
  unlock, money into a deal, money back and profit with what was locked and in deals after each line, and their deals.
  Item wise (2026-11-30, docs/mockups/investment-statement.html):
  - Pick the investor by typing their name or any part of their phone; the list shows their money with us.
  - The **Statement** tab has an **Items** column: money into a deal names the items with their rate ("Milk 100 pcs
    @ 30.00"); money back and profit name the items.
  - The **Items** tab (deals made in the dates chosen) lists every item of their deals under a heading per deal (deal,
    purchase, supplier, date, their money = stake % at their % of profit, status): bought, rate, item cost, their
    money (the deal's money spread over its items by cost), sold, left, sales before tax, profit, their share (item
    profit × stake × their %, nothing when the deal made no profit). A settled deal counts what sold up to settlement.
  - **Download PDF** (key D, `report.export`): A4 with the business, the investor and phone, the period, four
    figures, items by deal and every movement (`ReportDef.pdf` → `lib/reports/pdf-action.ts` → `lib/pdf/report-pdf.ts`).
- Figures come from `services/investment-reports.ts` (`dealFigures` — live while open, frozen once settled).

## Phase 5 — the investor's statement link (built)

- On the investor page, **Copy statement link / WhatsApp / Rotate link** (`investments.statement.share`) make the
  read-only `/iv/<token>` page (`investors.public_token`, `<businessId>-<ulid>` like the contact statement; rotating
  stops older links; skipped by the auth proxy). It shows only that investor: money with us (in deals, locked, free),
  their profit (paid and so far), each of their deals (their money and stake, sold, profit on the stock, their share)
  and their movements — never other investors or the shop's share. It closes when the module is switched off or the
  contact is deactivated.

## Permissions

The module must be on (`businesses.enabled_modules.investments`), and then each part has its own key. **No built-in
role but Admin gets any of them** (`DEFAULT_ROLES`; migration 0072 took them off existing roles before release): the
owner grants them part by part in Settings › Roles.

| Key | Gives |
| --- | --- |
| `investments.view` | Investors list and page, the Investor card on the contact |
| `investments.manage` | Add / edit investors |
| `investments.lock` / `investments.unlock` | Lock / unlock an investor's money |
| `investments.invest` | **Pay with investors** on a purchase (also needs `purchase.add_payment`) |
| `investments.undo` | Undo an investment (dangerous) |
| `investments.settle` | Settle a deal (with `investments.profit.view`; it books the profit share without `expense.pay`) |
| `investments.deals.view` | The purchase's "Paid by investors" card, the investor's Deals |
| `investments.profit.view` | Sales, cost, profit and the split everywhere (without it those figures and columns are left out) |
| `investments.dashboard` | The investments dashboard |
| `investments.reports` | Investment reports |
| `investments.statement` / `investments.statement.share` | The investment statement / its link |

## Accounting — how it reaches the books

- Investors' money is a **liability**: a wallet top-up is Dr cash/bank, Cr the investor (Advances from Customers on the
  Balance Sheet). Locking and putting money into a deal post nothing — it is still owed to them; the stock it bought
  is Stock-in-hand.
- The investors' payment for a purchase is an ordinary supplier payment (Dr supplier, Cr the account).
- Sales of that stock are ordinary sales (Sales, Profit reports, GST).
- Settlement: the profit share is an expense "Investors' profit share" (Indirect Expenses in the P&L) paid from the
  investors' account, and the same amount comes back into the investor's wallet on that account — net Dr expense,
  Cr the investor. The account and the cash drawer (both payments on the same open register) net to nothing; the
  account's statement and the Day book show the two lines. Capital back posts nothing.
- The contact statement shows funds added, own purchases, profit and withdrawals (§Statements).

## Guards (checked across modules)

- The investors' supplier payment can't be removed on its own (and its Remove button is hidden); Undo investment instead.
- A purchase edit can't take the total below the investors' part; cancelling needs the deal undone first.
- The profit expense can't be cancelled or edited; the profit wallet line can't be edited.
- Withdrawals, "pay from wallet", POS / invoice wallet, rental advances are capped at the free money.
- Merging two customers who are both investors is refused (one investor follows the kept customer).
- Moving a business, backups and sync pick the four tables up by `business_id` / `uid`.

## Open questions (defaults used until decided)

1. Losses — default: investors do not share losses (capital comes back in full).
2. When returns are paid — default: at settlement.
3. Stock that does not sell — default: "Settle now" gives the investors their money back; the unsold stock is the shop's at cost.
4. Lock — chosen amount (built), with "Lock all".
5. Portal users — default: staff only; investor link is Phase 5.
6. "Pay with investors" in the counter's quick Buy stock — default: back-office Purchases only.
