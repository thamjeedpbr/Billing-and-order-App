# 15 — Worked Example: A Chicken Stall, One Day

How the modules fit together for a small shop with a counter, two cutting stations, a scale on each, a delivery boy and a WhatsApp number. The goal is that **staff never think about "documents"** — they take orders, cut, bill, deliver. The system does the rest.

## The set-up (done once, 30 minutes)
| Setting | Value |
|---|---|
| Location | "Kakkanad stall", 1 counter terminal, printer at counter (bills), printer + tablet (KDS) at each cutting station, scale at each station and one at the counter |
| Stations | Cutting 1, Cutting 2 (auto-balance ON: new orders go to the one with fewer open tickets) |
| Products | **Chicken (raw)** — the stock item purchased in kg; sold items Chicken curry cut, Chicken skinless, Chicken breast, Liver (kitchen items, `sold_by_weight`, qty editable ±20 %), with one **recipe** "Chicken (raw) → curry cut / breast / skinless / liver / bones" (used for cancelled-order stock adds and, later, planned cutting); Eggs (dozen) and Masala packets (direct sale, no kitchen) |
| Prices | Retail price group; Wholesale group for 3 hotel customers (−₹15/kg) |
| Order defaults | Order type default = Takeaway; ready-by = now + 10 min; token resets daily; billing mode = *counter confirms* |
| Delivery | 2 zones (0–3 km ₹20, 3–6 km ₹40, free above ₹800), rider = Anas |
| Payments | Cash, UPI (QR on customer display), Credit (only for the 3 hotels, limits set) |
| Permissions | Cashier role: POS, orders, confirm from counter, refunds up to ₹500. Cutter role: KDS only. Owner: everything |
| Modules switched OFF | Manufacturing, Lanes, Commissions, PO approval, Requisitions, Serials |

## 7:00 — Stock arrives
Owner opens the **purchase order** he created last night for the supplier (120 kg live chicken) → **Receive**: types actual 118.4 kg, batch "0914-A" auto, no expiry (setting off for live chicken), cost ₹128/kg → stock in. Pays ₹10,000 cash now, rest due. *Two screens, one minute.*

## 7:15 — Register opens
Cashier logs in with PIN → **Open register** with ₹2,000 float. Customer display shows the promo slideshow and the empty token board.

## Order 1 — walk-in, "2 kg curry cut"
1. Cashier taps **Chicken curry cut**, types `2` (kg) → the line is a kitchen item, so the screen is already in **Order** mode: Takeaway, token **001**, ready by 7:28, station auto = Cutting 1. Taps **Send** (one tap; no customer needed). Optional: taps *Advance* → customer pays ₹500 by UPI QR on the display.
2. KOT prints at Cutting 1; tablet shows **001 · Curry cut 2.000 kg · ready 7:28**.
3. Cutter cuts, puts on the scale → tablet shows **2.140 kg (stable)** → taps **Confirm**. Done. Token 001 turns **READY** on the board with a chime "Token one ready".
4. The moment the cutter confirms, a **draft bill for 2.140 kg = ₹556** appears in the counter's **Pending bills** panel. Cashier taps it → **Collect payment** → ₹56 balance (advance applied) → bill prints. Token disappears.
*Cashier: 3 taps. Cutter: 1 tap.*

## Order 2 — phone order for delivery at 12:30
Cashier taps **New order** → customer search by mobile (found: Mrs. Rekha, address saved) → order type **Delivery** (charge ₹20 auto from zone) → adds Skinless 1.5 kg + Eggs 1 dozen → sets **ready by 12:15** (chip "+ custom") → **Send**. The eggs line is a direct item (no kitchen), only the chicken goes to the station; the ticket sits in **Upcoming** until 11:55 (20 min lead) and then fires to Cutting 2 automatically. At 12:10 it's confirmed at 1.480 kg → order ready → cashier taps **Bill** → **Assign rider Anas** → Anas sees it on his phone with the map link and "collect ₹612 COD". He delivers, taps **Delivered**, enters cash received. Evening register close shows Anas's COD to hand over.

## Order 3 — the hotel (wholesale, credit)
Hotel Mariya calls for 25 kg live chicken. Cashier picks the customer → price group switches to **Wholesale** automatically → 25 kg → **Send** to Cutting 1 (auto-balance picks the emptier one) → confirmed at 25.6 kg → **Bill on credit** (within limit ₹50,000; due date = +7 days from pay terms). Invoice goes to the hotel on **WhatsApp** with the public link. Friday, the owner opens Contacts → Hotel Mariya → **Share statement** → the ledger PDF goes on WhatsApp; the hotel pays by bank transfer; cashier records **Pay contact due**, which settles the oldest invoices first.

## Order 4 — customer changes mind after cutting
Token 007 (1 kg breast) is confirmed 1.05 kg but the customer walks out. Cashier taps **Cancel order** → reason "customer left" → the dialog asks **"Add to stock — which product?"** and lists what can be made from raw chicken (from the recipes): Curry cut, Breast, Skinless, Liver… Cashier picks **Chicken breast**, quantity pre-filled 1.05 kg → **Add**. Done — no PIN. Breast stock is up 1.05 kg at cost; the next customer asking for breast is served from it without cutting (the station ticket says "1.05 kg ready available"). Nothing to refund. Tonight's report shows one cancellation and 1.05 kg added to stock.

## Order 5 — busy rush, cutter shouts the weight
Six tokens are open. Cutting 2's tablet battery dies. The cutter shouts "004 is 1.32, 005 is 2.9". The cashier, who has **confirm from counter**, types both on the orders board and taps **Confirm selected**. Both tokens go READY; the report later shows these were counter-confirmed.

## Direct sales all day
Masala packets and eggs are scanned and billed straight away — no order, no kitchen, one tap to Cash.

## 21:30 — Close
- Cashier **closes the register**: expected cash (sales − refunds − ₹300 tea expense paid from drawer) vs counted → variance ₹0.
- Owner's phone: **dashboard** — sales ₹38,420, gross profit ₹6,900 (real FIFO cost of 118.4 kg), hotel dues ₹41,000, stock left 9.2 kg, **ordered-vs-actual variance +3.1 %** (normal for chicken), station load 31/29 tickets, avg ready time 6 min, one cancellation.
- Nightly job: stock recompute check, expiry alerts (none), WhatsApp reminder to a hotel whose invoice is 8 days overdue.

## Why this is simple for staff
| Role | What they see | Taps for the common case |
|---|---|---|
| Cashier | One POS screen; kitchen items automatically make it an order; token, station, time are pre-filled; **Send** and later **Bill** | 3 |
| Cutter | A tablet with big cards; scale fills the weight; **Confirm** | 1 |
| Rider | A list on the phone: address, call, map, amount; **Delivered** | 2 |
| Owner | Dashboard + statements + approvals only when something needs him (refund above limit, cancel after cutting) | — |

Everything advanced (requisitions, PO approval, lanes, commissions, manufacturing) is **switched off** for this shop, so it never appears in menus or permission screens. If the same owner opens a second stall or starts making pickles from a recipe, he switches those modules on — no new software.

## Presets
Offer this configuration as an **industry preset** at onboarding ("Meat / fish counter"), alongside "Grocery / retail", "Wholesale distributor", "Manufacturer", "Restaurant counter". A preset = module toggles + default settings + roles + sample products.
