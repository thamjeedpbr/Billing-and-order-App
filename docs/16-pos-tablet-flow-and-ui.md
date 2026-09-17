# 16 — Sales & Sales-Order Flow Cross-Check + Tablet POS UI Plan

## A. Cross-check: does the documented flow work in real life?

Walked the docs (sales.md, sales-orders.md, kitchen-orders.md) through a chicken stall, a grocery counter and a hotel-supply case. The loop **order → cut/confirm → bill** is right. Five gaps found and fixed below.

| # | Gap found | Real-life problem | Fix (now in the rules) |
|---|---|---|---|
| 0 | Ready orders needed a manual "create invoice" step | Extra decision for the cashier | On ready the system **auto-creates the draft bill**; the cashier only collects payment (sales-orders.md §Ready → draft bill) |
| 1 | **Mixed cart** (eggs + chicken) was ambiguous — bill eggs now or later? | Cashier hesitates; two bills for one customer | **One cart = one order = one bill.** If any line is a kitchen item the whole cart becomes an order; non-kitchen lines are not sent to the kitchen and are billed together when the order is ready. The cashier never chooses. |
| 2 | **Pay now vs pay at collection** not defined | Many shops take money first; others after cutting | Two buttons on every order: **Send** (pay later) and **Send & Pay** (pay estimate now as advance). At Bill time the difference is shown as *"+₹18 to collect"* or *"−₹12 change"*; if the difference is within `settle_tolerance` (e.g. ₹5) it is auto-rounded off (setting). |
| 3 | **Ordering by pieces, billing by weight** ("2 chickens", "half a bird") wasn't supported | Chicken is ordered by count, sold by kg | Product gets an **order unit** (pcs / half / quarter / kg) and a **billing unit** (kg). Cashier types `2 pcs`; kitchen confirms `3.62 kg`; bill is on kg. Quick chips on the keypad: ½, 1, 1½, 2 kg / 1, 2 pcs. |
| 4 | **Finding the order when the customer returns** | Ten tokens open, customer says "twelve" | Orders board is the POS home; **Ready** tokens are big cards at the top, sorted by readiness then age; tap the token → Bill sheet. Also a **token keypad** (type 12 → opens it) and scan of the token slip QR. |
| 5 | **Several walk-ins at once, no kitchen** (grocery side) | Cashier serving one customer while another asks a price | **Park** (hold) a direct cart with one tap; parked carts show as chips; resume by tap. Kitchen orders don't need parking — they *are* the parked state. |

Also tightened:
- **Naming for staff**: "Send" (to kitchen), "Bill", "Cancel", "Park". The words *sales order*, *invoice*, *document* never appear on the tablet.
- **Two numbers only**: the **token** (what the customer sees) and the **bill number** (on the receipt). Everything else is internal.
- **Edit after send**: adding an item to an open order sends *only the new item* as an "ADDED" slip; removing an unconfirmed item sends a "VOID"; both without re-asking anything.
- **Re-order**: on the customer's profile, "Repeat last order" (hotels order the same thing daily).
- **Direct sale stays two taps**: item(s) → Pay → done. No order, no token.

## B. The simplified rules (single source of truth)

1. Cart with **no kitchen item** → direct sale → **Pay** → bill printed. (Optional Park.)
2. Cart with **any kitchen item** → **order** (token, ready-by = +10 min, station auto). Buttons: **Send** / **Send & Pay**.
3. Kitchen confirms actual qty (scale or typed; cashier may confirm from the counter with permission).
4. Order becomes **Ready** → the system **auto-creates a draft bill** with the confirmed kg → it appears in the **Pending bills** panel (token board + chime). Cashier taps it → **Collect payment**: final amount, advance applied, balance/change → bill finalised and printed. Delivery orders then get a rider.
5. **Cancel** at any point: before cutting = nothing to do; after cutting = "Add to stock — which product, how much?" (from recipes) → done. Refund within the cashier's limit or wallet credit.
6. Mistakes: **Reconfirm** qty (permission), **Edit time**, **Move station**, **Add item**, **Remove item** — all from the same order card.

## C. Tablet POS — UI plan

Target device: 10–11" Android/iPad tablet, landscape, touch only, sometimes propped on a stand; cashier stands; hands may be wet/greasy → **big targets (≥ 56 px), no hover, no long-press, no gestures needed** (swipe only as a shortcut, never required). Portrait works but landscape is primary. Runs as an installed PWA, full-screen, survives refresh, shows an offline banner and keeps working for direct sales from the local catalogue (sync later).

### C1. Screen map (three screens, one bottom tab bar)
```
┌─────────────────────────────────────────────────────────────────────┐
│  ORDERS (home)        │   SELL (cart)        │   MORE (register, day, settings)   │
└─────────────────────────────────────────────────────────────────────┘
```
- **ORDERS** — today's board. **SELL** — the cart + product grid. **MORE** — open/close register, today's sales, parked carts, printers/scale status, logout. A persistent **status strip** at the top: register open ✓, printer ✓, scale ✓, online ✓, station queue counts (C1: 3, C2: 2).

### C2. ORDERS board (home)
```
┌──────────────────────────────────────────────────────────────────────┐
│ ● PENDING BILLS (3) — drafts auto-created on confirm [ Token ⌨ ] [ + New ] │
│ ┌────────┐ ┌────────┐ ┌────────┐                                      │
│ │  012   │ │  009   │ │  014   │   big cards: token, name/phone,      │
│ │ Rekha  │ │ walk-in│ │ Hotel M│   items summary, ₹ final, "BILL"     │
│ │ 2.14kg │ │ 1.05kg │ │ 25.6kg │   green; tap → Collect payment      │
│ │ ₹556   │ │ ₹410   │ │ ₹7,680 │                                      │
│ └────────┘ └────────┘ └────────┘                                      │
│ ● IN KITCHEN (5)  sorted by ready-by                                  │
│ 015 · C1 · curry cut 2 kg · 4 min left        [ Confirm ] [ … ]       │
│ 016 · C2 · breast 1 pc · 9 min left           [ Confirm ] [ … ]       │
│ 017 · C1 · delivery 12:30 · upcoming                                  │
│ ● BILLED, WAITING (2)  (delivery / not yet collected)                 │
│ 011 · out with Anas · ₹612 COD        010 · ready to collect          │
└──────────────────────────────────────────────────────────────────────┘
```
- Row **[ … ]** opens a sheet: Add item · Edit time · Move station · Reconfirm qty · Cancel · Reprint KOT · Share.
- **Confirm** on a row = inline actual-qty field with the counter scale reading (if any) + Confirm (only for users with the permission).
- Ready cards **pulse once** and play the chime; the customer token screen mirrors them.
- Pull to refresh not needed (Realtime), but present as a fallback.

### C3. SELL screen (cart + grid)
```
┌───────────────── CART (40 %) ─────────────────┬──────────── PRODUCTS (60 %) ────────────┐
│ [ Walk-in ▾ ]  [Takeaway|Dine-in|Delivery]     │ [🔍 search / scan]                        │
│ Ready by 12:28 ▾     Station: C1 ▾ (auto)      │ [Chicken][Eggs][Masala][Ready-cut][All]   │
│ ───────────────────────────────────────────    │ ┌──────┐┌──────┐┌──────┐┌──────┐          │
│ Curry cut        2 kg   ₹520   ✎  ✕            │ │Curry ││Skinless│Breast││Liver │  big     │
│ Eggs (dozen)     1      ₹72    ✎  ✕            │ │ cut  ││      ││      ││      │  tiles   │
│                                                │ └──────┘└──────┘└──────┘└──────┘  with    │
│                                                │ ┌──────┐┌──────┐┌──────┐┌──────┐  price & │
│ Subtotal ₹592  Charges ₹0  Total ₹592          │ │Eggs  ││Masala││Whole ││Bones │  stock   │
│ ───────────────────────────────────────────    │ └──────┘└──────┘└──────┘└──────┘          │
│ [ PARK ]        [ SEND ]     [ SEND & PAY ]    │  tap tile → qty keypad sheet:              │
│  (direct sale: [ PARK ]           [ PAY ] )    │  ½ 1 1½ 2 kg · 1 2 pcs · 7 8 9 … · OK     │
└────────────────────────────────────────────────┴───────────────────────────────────────────┘
```
- Tapping a tile adds qty 1 (or opens the keypad for weight items — setting). Keypad has **unit toggle (kg / pcs)** for products with an order unit, weight chips, and "from scale" if a counter scale is connected.
- The bottom buttons **change by cart content**: no kitchen item → *PAY*; kitchen item → *SEND / SEND & PAY*. Colour-coded (green = money, blue = kitchen).
- Customer chip: tap → search by mobile (numeric keypad first), recent customers, "+ new" with just name + mobile. Selecting a hotel switches the price group silently (badge "Wholesale").
- Order type chips change the header: Dine-in → table picker; Delivery → address sheet (saved addresses first, map pin optional, zone & charge auto).
- Ready-by chip: +10 / +20 / +30 / +1 h / pick.

### C4. Collect-payment sheet (from a Pending-bill card, or PAY on a direct sale)
```
┌──────────────── Token 012 · Rekha ────────────────┐
│ Curry cut   ordered 2 kg → 2.140 kg      ₹556.40 │
│ Eggs        1 doz                          ₹72.00 │
│ Advance paid (UPI)                       −₹500.00 │
│ ────────────────────────────────────────────────  │
│ TO COLLECT                              ₹128.40   │  ← huge
│ [ CASH ]  [ UPI ]  [ CARD ]  [ CREDIT ]  [ SPLIT ]│
│ Cash tendered: [ exact ] [ 200 ] [ 500 ] [ ⌨ ]    │
│ Change: ₹71.60                                    │
│ [ BILL & PRINT ]                    [ WhatsApp ]  │
└───────────────────────────────────────────────────┘
```
- UPI shows the QR on the customer display; when the gateway confirms (later) the button turns green automatically.
- Credit only appears for customers with a credit limit; shows remaining limit.
- One tap **BILL & PRINT** finalises the draft into the invoice and prints; the card disappears from Pending bills.

### C5. Cancel sheet
"Cancel order 012 — reason [chips] — **Add to stock?** [Product list from recipes, qty pre-filled] [Don't add — write off] — CONFIRM". Refund line appears only if money was taken (Refund cash / Keep as credit).

### C6. MORE
Open/close register (denomination keypad, expected vs counted), Today (sales, cash, UPI, credit given, cancellations), Parked carts, Devices (printer test, scale live reading), Sync status, Logout / switch user by PIN.

### C7. Design rules for the tablet
- Font 16–18 px body, 28–40 px for token & amounts; contrast AA; colour + icon + text for status.
- Every primary action reachable within **≤ 3 taps** from the home board; destructive actions need a second tap (confirm), never a PIN unless a limit is exceeded.
- Keyboard-free by default: numeric keypads everywhere, product search via tiles/categories; the on-screen keyboard only for names/addresses.
- **Realtime updates** without refresh; optimistic UI (card moves immediately, reverts on error).
- Sounds: new ready (chime), error (short buzz), print failure (distinct tone + banner "KOT not printed — Reprint").
- Works one-handed on the right side (buttons bottom-right), left-handed toggle mirrors the layout.
- Offline: catalogue, prices, customers cached; direct sales queue locally; orders need connectivity (kitchen needs them) — banner explains.
- Onboarding: first launch pairs printer/scale/customer display by scanning a QR from Settings.

### C7b. Cutting-station screen (final spec — built for busy hands and older staff)
Mock-up: `docs/mockups/counter-and-cutting-station.html` (also at https://claude.ai/code/artifact/d228fe47-4f2c-47f0-8473-261cb16141c7)
```
┌── Cutting 1 · scale ✓ · printer ✓ ─────────────────────────────────────────────┐
│ ORDERS (oldest first)      │  012            Chicken curry cut                 │
│ 012 curry cut 2 kg  Waiting│  Customer asked: 2 kg · Rekha                     │
│ 013 breast 1 pc     Waiting│  ⚖ Scale reads 2.14 kg (stable)  [Use scale]      │
│ 014 skinless 25 kg  Waiting│  ┌───────────────────────────── kg ┐              │
│ 011 curry 1.5→1.62 [Ready✓]│  │  2.14                            │  huge digits │
│ 010 liver 0.5→0.54  Ready  │  └──────────────────────────────────┘              │
│                            │  7 8 9 ½kg │ 4 5 6 1kg │ 1 2 3 2kg │ . 0 ⌫ Clear   │
│                            │  [   CANCEL (red)   ] [   SUBMIT WEIGHT (green)  ] │
└────────────────────────────┴───────────────────────────────────────────────────┘
```
- **Left column** = the order queue in arrival order; each row shows token (big), item, asked qty, and once weighed the actual kg. Colour by state: blue *Waiting*, yellow *Weighed*, green *Ready*.
- **Right panel** = the selected order with **one job**: enter the kg. Scale reading fills it with one tap (or auto when stable); otherwise the keypad with weight chips. No other fields.
- **Submit (green)** saves the weight → the order turns yellow *Weighed*, the cashier's panel lights up, and **the next waiting order opens automatically** so the cutter never has to pick.
- **Cancel (red)** → reason chips appear (optional) → *Confirm cancel*. The counter is then asked "add cut goods to stock?".
- Re-open any weighed row to **save a corrected weight** (same button, now "Save weight") — the same order is updated, the cashier sees it blink again.
- A weighed row shows a **Complete** button so the cutter marks it ready when it is packed (built as a required step: *Confirm weight → cut* = in process, *Complete* = ready). The cashier's *Collect* bills it; **Delivered ✓** on the orders board is the hand-over.
- Nothing else on the screen: no menus, no settings, 4 colours, text ≥ 18 px, digits 72 px, buttons ≥ 84 px tall. Device PIN once at start of shift.

### C7c. Cashier tablet = order taking + collection on one screen
- **Order taking is the main job** of the cashier tablet: the left/centre is the **Sell area** — search box (name, **SKU**, or barcode scan), category buttons, product tiles showing **name, SKU and price** (✂ badge on products that must go through cutting).
- Tapping a tile opens the **quantity sheet**: big keypad, unit chips (kg / pieces / half bird for cutting items), and **station chips** (Auto → Cutting 1 / Cutting 2) so the cashier can send that line to a specific station when needed; **Add to order**. Non-cutting items add with quantity only.
- The cart shows each line with its station; buttons Park / Send / Send & Pay (or Pay for direct sales).
- The **Pending bills** panel is a **collapsible sidebar**: a button in the top bar ("Pending bills · 3") hides or shows it, so the cashier gets the full width for order taking during a rush and pulls the panel back with one tap when customers return to pay. The badge count and the blink still show while it is hidden (the button itself flashes when a new weight arrives).
- One list of today's orders: **weighed/ready on top (yellow, blinking 3–4 times when the weight arrives)**, then *waiting at station* (grey), then *billed* (grey).
- Each yellow card: token, item, **actual kg (asked kg)**, customer, amount, and a single green button **Collect ₹556 & print**. One tap = advance applied, payment taken (cash default; UPI/card/credit one more tap), draft finalised to bill, receipt printed, order marked **delivered**. There is no separate "Ready" step at the counter.
- Waiting cards show where the order is ("At Cutting 1"); tapping one shows the order, lets the cashier add items or confirm the kg from the counter (permission).
- Delivery orders: Collect becomes **Bill & dispatch** (rider picks it, COD collected later).

### C8. Other devices (same app, different layouts)
- **Cutting station tablet**: KDS only — big ticket cards, scale widget, Confirm, Move, Call token.
- **Rider phone**: delivery list, call/map, Delivered + cash keypad.
- **Owner phone**: dashboard, approvals, statements/WhatsApp share, reports.
- **Customer display / token TV**: read-only, paired by PIN.

## D. Settings that keep it simple (defaults for a counter)
`default_order_type = takeaway`, `ready_by_minutes = 10`, `station_auto_balance = on`, `billing_mode = counter_confirms`, `settle_tolerance = ₹5`, `confirm_from_counter = allowed`, `cancel_after_prep = cashier`, `reserve_stock = off`, `print_kot = station printer`, `print_bill = counter printer`, `customer_display = on`.

## Desktop UI conventions (implemented Phase 1, 2026-09-14)

Reference: classic desktop billing software + Quikpair's desktop views (`DocumentTitleBar`, `DocumentMoneyPanel`, `SaleSidePanel`, `SaleCreate` workspace).

- **Look** — Inter + JetBrains Mono (self-hosted via next/font); one brand blue for navigation/primary, green only for money/confirm, red for danger; 6 px radius, hairline shadows, 120 ms transitions.
- **Shell** — title bar (business ▸ location, clock, user menu) → menu bar with dropdowns + **"+ New"** quick-create → grouped sidebar with icons → status bar (user · role · location · hotkey legend).
- **Hotkeys** — `F2` new, `F3`/`/` search, `Ctrl+S` save, `Esc` cancel/back. Transaction screens will add `F4` customer, `F8` draft/pay, `F9` complete (Quikpair convention).
- **Lists** — toolbar: search box (magnifier + F3 hint) · segmented quick filters (Active/Inactive/All, Kitchen/Weighed) · primary action; grid with row numbers, grid lines, zebra, sticky header; pager footer.
- **Record page** — `RecordHeader`: back · title · code · meta · status pills · action toolbar (future: Statement, Receive payment, Stock history, Print label).
- **Editor page** — `EditorLayout`: full-height workspace; header strip (back · title · hints); scrolling main with group boxes; fixed 360 px right panel of `SideSection`s (status, stock, kitchen / terms & money) ending in a footer with **Cancel | Save** (Ctrl+S).
- **Transactions (Phase 2–3)** — same `EditorLayout`: main = line-items grid (scan/search row on top, qty ± , per-line tax); side = party card (F4) · dates · charges ledger (subtotal, discount %/₹ toggle, tax, round-off) · notes; footer = grand total (large) + `Save draft F8` / `Complete F9`. View page adds a money panel: charges → grand total → paid/returned → **balance due** + Pay button.
- **Feedback** — toasts (top-right, 3 s; errors 6 s), `<dialog>` confirms (Enter/Esc), route-level skeleton while loading.
- **App-like navigation (2026-09-14)** — this is a business app, not an SEO site: pages are rendered on demand only as the data API. Every navigation shows a top progress bar (`NavigationProgress`); the page header/toolbar renders immediately and the KPIs + grid stream in via Suspense (`TableSkeleton`/`StatsSkeleton`); router `staleTimes` makes revisits within 60 s instant; grids page from the server on scroll. Per-request DB work is minimised (session = 1 query; detail pages fetch in parallel; Hyperdrive pools connections at the edge).
