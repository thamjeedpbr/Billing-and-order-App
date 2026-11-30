# Investments (optional module `investments`)

Contacts put money with the shop; the shop uses it to buy stock; when that stock sells, the investor gets their money
back plus a share of the profit. Built in phases — **Phases 1–3 are built**, Phase 4 is the agreed design.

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
  Lock / Unlock, lock history, the wallet panel to add funds / withdraw). The contact page shows "Locked … · Free …"
  under the wallet for an investor.
- Permissions: `investments.view`, `investments.manage` (add / edit investors), `investments.lock`.

## Statements (agreed)

- **Contact statement / wallet** shows only the investor's own money movements: funds added, "Paid for your purchase,
  Bill …" (their own shopping from free money), investment profit (one line per settled deal), withdrawals. Money put
  into a deal and capital coming back are **not** shown there: the balance shown is the investor's total with us
  (free + locked + in deals), so investing does not change it. A loss, if investors share losses, shows as a line.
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
- Guards: the investors' payment can't be removed on its own (Undo investment instead); editing an ordered purchase
  can't take its total below the investors' part; cancelling needs the payments removed first, so the deal is undone
  first.
- **Undo investment** (on the purchase): only while none of the purchase's stock has gone out (sold or sent back). The
  investors' payment is removed (owed to the supplier again), each stake returns — `from_locked` back to locked, the rest
  free — and the deal is `cancelled`. A new deal may then be made.
- Screens: the purchase shows "Paid by investors" (deal no, each investor's amount, stake %, profit %) and tags the
  payment; the investor page shows In deals, a Deals table and the History with Invested / Came back; the investor list
  and the contact's Investor card show In deals.
- Not offered on the counter's quick Buy stock (open question 6).

## Phase 3 — profit when the stock sells, and settlement (built)

- **Profit is worked out live** from the purchase's batches: every final sale line records the units it took from each
  batch (`stock_layer_allocations`; "Select batch" lets staff choose), so per deal (`dealMoney`):
  units sold = allocated − returned, cost = units × the batch's unit cost, sales = the line's net price (after the line
  and bill discount, before tax — the same net as the profit report) × units. Returns (`qty_returned`) and cancelled
  bills (their allocations go) correct it by themselves; nothing is stored per sale.
- Split: stake = the investor's amount ÷ the purchase total; investor's cut = max(profit, 0) × stake × their profit %,
  to 2 places; the shop gets the rest (and the whole of a loss — investors don't share losses, question 1).
- Example: 1,000 × 30 = 30,000; investor A 20,000 (66.67%) at 40%; sold at 40 → profit 10,000; A's share of profit
  6,666.67 × 40% = **2,666.67**; owner 3,333.33 + 4,000 = **7,333.33**.
- **Settle** (on the purchase, permission `investments.invest`): when everything is sold ("ready to settle") or any time
  ("Settle now" — the unsold stock becomes the shop's at cost and its later sales are the shop's, question 3). One
  transaction, refused in a closed period:
  - each stake's money comes back (`from_locked` back to locked, the rest free; entry `capital_return`, "… settled");
  - each investor's cut is booked as an **expense** under the category "Investors' profit share" (created on first use,
    `meta.investmentDealId`), paid from the account that holds the investors' money, and the same amount goes **into
    the investor's wallet** as a payment in on that account (`ref_type 'investment_deal'`, note "Investment profit —
    IVT…"). The account nets to nothing, the P&L shows the cost, and the contact statement shows one profit line
    (entry `profit`);
  - the deal becomes `settled` with its figures frozen (units, cost, sales, profit, owner's share; each stake's profit).
- Guards: a deal settles once; the profit expense can't be cancelled and the profit wallet line can't be edited.
- Screens: the purchase's "Paid by investors" card shows sold / sales / cost / profit / the shop's share and each
  investor's profit (so far, then paid) and the Settle button; the investor page's Deals table shows their profit.
- Limits (to revisit): no undo of a settlement; returns after settlement are the shop's; a stock transfer makes new
  batches at the other location, which the deal no longer follows; a purchase return does not reduce the stakes.

## Phase 4 — investment portal

Dashboard (funds, locked, free, in deals, unsold stock value, profit to date investor vs owner) and reports: investment
statement per investor, deals, product-wise, owner earnings, totals. Phase 5 (optional): a read-only statement link for
each investor.

## Open questions (defaults used until decided)

1. Losses — default: investors do not share losses (capital comes back in full).
2. When returns are paid — default: at settlement.
3. Stock that does not sell — default: "Settle now" gives the investors their money back; the unsold stock is the shop's at cost.
4. Lock — chosen amount (built), with "Lock all".
5. Portal users — default: staff only; investor link is Phase 5.
6. "Pay with investors" in the counter's quick Buy stock — default: back-office Purchases only.
