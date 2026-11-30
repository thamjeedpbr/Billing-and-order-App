# Investments (optional module `investments`)

Contacts put money with the shop; the shop uses it to buy stock; when that stock sells, the investor gets their money
back plus a share of the profit. Built in phases — **Phase 1 is built**, the rest is the agreed design.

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

## Phase 2 — "Pay with investors" on a purchase

Modal on the purchase payment: pick active investors with enough locked + free money, amount each, profit % (default
from the profile, changeable for this deal). The rest is paid from the business's own account. One numbered
**investment deal** per purchase; each investor's amount leaves their wallet (no cash moves — it is already in the
accounts); the supplier payment for the investor part comes from the account that holds investor funds; each batch the
purchase creates records each investor's stake (fraction of the purchase total + profit %). Ordered-then-received
purchases attach stakes when stock is received.

## Phase 3 — profit when the stock sells

Every sale line already records which batch each unit came from (`stock_layer_allocations`; "Select batch" lets staff
choose). Per sale line × investor: units, cost recovered, net sale (after discount, before tax), profit, investor's cut
= stake × profit × profit %, owner's cut = the rest. Returns and cancels reverse. Settlement when the deal's stock is
sold (or "Settle now"): capital + profit back into the wallet.

Example: 1,000 × 30 = 30,000; investor A 20,000 (66.67%) at 40%; sold at 40 → profit 10,000; A's share of profit
6,666.67 × 40% = **2,666.67**; owner 3,333.33 + 4,000 = **7,333.33**.

## Phase 4 — investment portal

Dashboard (funds, locked, free, in deals, unsold stock value, profit to date investor vs owner) and reports: investment
statement per investor, deals, product-wise, owner earnings, totals. Phase 5 (optional): a read-only statement link for
each investor.

## Open questions (defaults used until decided)

1. Losses — default: investors do not share losses (capital comes back in full).
2. When returns are paid — default: at settlement.
3. Stock that does not sell — default: "Settle now" buys out the remaining stake at cost.
4. Lock — chosen amount (built), with "Lock all".
5. Portal users — default: staff only; investor link is Phase 5.
6. "Pay with investors" in the counter's quick Buy stock — default: back-office Purchases only.
