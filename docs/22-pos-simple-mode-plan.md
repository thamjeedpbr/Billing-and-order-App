# 22 — Simple POS: UX plan for low-literacy and older cashiers

> **Status:** the plan, 2026-10-29. Simple POS has been built since (`src/components/pos/simple`; docs/17 has the status). Builds on docs/16 (tablet POS flow) and the current `src/components/pos/PosScreen.tsx`.

## 1. Who we are designing for

| Persona | What they can do | What goes wrong today |
|---|---|---|
| **Older shop owner** (55–70, runs the counter) | Reads big text slowly, knows prices by heart, uses WhatsApp | Small 12–14 px text, many controls at once, long English labels |
| **Helper at the counter** (little schooling, speaks Malayalam/Hindi) | Recognises pictures, numbers and colours; cannot read "Tendered", "Account", "KOT" | Word-only tiles, accounting vocabulary, keyboard hotkeys they never use |
| **Cutter / packer** (not in scope here, already has the KDS) | — | — |

Design rule for both: **one job per screen, one big button per step, numbers and pictures before words, nothing hidden behind a hotkey, a gesture or a hover.**

## 2. What the POS does today (as built)

Entry: `/pos` (`pos.access`). Server loads catalogue, parked bills, pending kitchen orders, stations, register, then renders the single 2,800-line client component `PosScreen`.

Two paths, chosen automatically by the cart (docs/16 §B):

1. **Direct sale** — no cutting item in the cart. Tap tiles → cart → **Pay** (F9) → *Collect payment* sheet (Cash / UPI / Card / Bank / Cheque, tendered, change) → **Bill & print** → *Sale complete* sheet → new sale. Stock goes out FIFO in the same transaction (`saveSale` in `services/sales.ts`).
2. **Order** — any item with `requires_processing` (✂), or an order type / future date is chosen. Footer becomes **Park · Send (KOT) — pay after cutting** and **Credit · Pay ₹x**:
   - *Send* creates a sales order with a token, sends a ticket to the station, nothing is paid.
   - *Pay* sends the order **and** records the money as an advance.
   - The cutter confirms the real weight on `/kds`; the order turns *ready*, a draft bill is created automatically, and it appears in the **Orders** drawer (top-left "Orders · n", chime via Supabase Realtime).
   - Cashier taps the ready card → *Collect balance* (advance applied, difference shown) → bill finalised, printed, order delivered.

Side features on the same screen: customer picker (F4, walk-in default), price group dropdown, Dine-in / Takeaway / Delivery chips, Deliver now / tomorrow / date, per-line price edit, per-line and bill discount, variants (Grouped / Separate), Featured tab, Park (F6) with a parked-bills drawer, Credit bill, register banner, "Detailed bill" link to the full invoice editor.

## 3. What makes it hard for our personas (observed on the live screen)

| # | Problem | Where |
|---|---|---|
| P1 | **Too much on one screen.** Nav bar (Sales/Kitchen/Inventory/Lanes/Accounts), trial banner, register status, hotkey legend, search, Featured/All, Variants/Grouped/Separate, price-group dropdown, order-type chips, deliver chips + date field, discount dropdown + box, totals block, 2–4 footer buttons. | `PosScreen` header, catalogue bar, cart aside |
| P2 | **Text is small** (12–14 px body, 11 px badges); touch targets 28–40 px. Docs/16 asked for ≥ 56 px. | everywhere |
| P3 | **Words a helper cannot read**: "Tendered", "Account · Cash drawer", "Default price", "Grouped / Separate", "KOT", "Detailed bill", "No register open", "Credit", "Park". | pay sheet, header, footer |
| P4 | **Keyboard-first design** (F3/F4/F6/F9, Enter adds first match, Esc clears) is invisible and meaningless on a touch tablet; the legend takes space. | header + status bar |
| P5 | **Quantity / weight entry needs a keyboard**: `1` with tiny ±, decimal typed into a 7-px-tall input. No big keypad, no ½ / 1 / 1½ / 2 kg chips (planned in docs/16 C4, not built). | cart line |
| P6 | **Tile vs variant chip ambiguity**: tapping the tile adds "no variant — or tap a variant below"; chips are 20 px tall. Tiles have no picture although `products.image_url` exists. | catalogue grid |
| P7 | **Four footer buttons in order mode** with long labels ("Send (KOT) — pay after cutting"); the cashier has to *choose*. Docs/16 says the cashier never chooses. | cart footer |
| P8 | **Pay sheet is an accountant's form**: 5 method buttons, a Method/Account/Amount/Tendered row, a ＋ for split payments, chips ₹1000 / ₹2000 / Exact. | `CollectPaymentModal` |
| P9 | **Confirmations are text dialogs** ("Clear the cart? Everything in the cart is removed…") with no icon or colour cue; mistakes need reading to recover. | `useConfirm` |
| P10 | **No language, no text-size, no audio.** The app has no i18n layer at all; totals are never spoken or chimed on the counter side. | app-wide |
| P11 | One 2,800-line component makes any of the above risky to change. | `PosScreen.tsx` |

## 4. Target: the "Simple POS"

Not a redesign of the existing screen. A **second layout** for the same cart state and the same server actions, switched on per business and overridable per user/role, so a trained cashier can keep the dense "Classic" screen and the owner's mother gets "Simple". Both call `saveSale`, `settleOrder`, `parkSale`… unchanged — the plan is UI-only.

### 4.1 Three screens, bottom bar (docs/16 C1, kept)

```
┌───────────────────────────────────────────────────────────────┐
│  🧾 ORDERS (3)         🛒 SELL           ☰ MORE                │
└───────────────────────────────────────────────────────────────┘
```
- **SELL** opens by default when there is nothing to collect; **ORDERS** when a ready token is waiting (badge + chime + yellow).
- **MORE** hides everything a helper never needs: register open/close, today's total, parked bills, printer/scale status, text size, language, logout, "Classic screen".
- The app nav bar, trial banner and hotkey legend are **not rendered** in Simple mode (full-screen POS).

### 4.2 SELL screen

```
┌──────────────────────────────┬──────────────────────────────┐
│ [🔍 big search]  [📷 scan]   │  👤 Walk-in   (tap to change) │
│ ─ categories as big chips ─  │                              │
│ ┌──────┐ ┌──────┐ ┌──────┐   │  🐔 Broiler Alpha   1 kg  310│
│ │ 🐔   │ │ 🥚   │ │ 🍗   │   │  🐔 Broiler Shawai  1 kg  320│
│ │Broiler│ │ Eggs │ │Curry │   │                              │
│ │₹310/kg│ │₹7/pc│ │cut ✂ │   │                              │
│ └──────┘ └──────┘ └──────┘   │  ──────────────────────────  │
│   (picture, name, price,     │  TOTAL          ₹ 630        │
│    colour per category)      │  ┌────────────────────────┐  │
│                              │  │   💵  PAY  ₹630         │  │ ← 72 px, green
│                              │  └────────────────────────┘  │
│                              │  [ Keep for later ]  [ ✕ ]   │
└──────────────────────────────┴──────────────────────────────┘
```
- Tiles ≥ 120 × 120 px, 18 px name, 20 px bold price, product photo or category colour + emoji icon when there is no photo. One tap = one unit added, with a short pop and a tick.
- **Variants** never sit on the tile: a product with variants opens a picker sheet with the same big tiles.
- **Quantity sheet** (tap the cart line): big ± , numeric keypad, unit chips **½ · 1 · 1½ · 2 kg** / **1 · 2 · 5 pcs**, and a **"Weigh"** button when a counter scale is paired. Shows the line amount live in 28 px.
  - **Price (2026-12-17):** with `pos.edit_price` the sheet also has a **Price per {unit}** field (struck-through list price and *Reset* once changed; the server re-checks the permission in `assertPricing`). Both fields take the touch keypad **and** a physical keyboard: real inputs with `inputMode="none"` (no on-screen keyboard), tap a field to pick it, Enter moves Quantity → Price → Done, ↑ / ↓ (or + / −) step the quantity, Esc closes; the POS hotkeys (F9…) are off while it is open.
  - **Start on Price (2026-12-17):** More › *When I tap an item, type the* **Quantity / Price** (per device, cookie `pos_start_on`; shown only with `pos.edit_price`) picks where the cursor starts. Who may change prices at all is the `pos.edit_price` permission — per role, or per user under Settings › Users (permission overrides).
- **One primary button per state** (the cashier never chooses): no cutting item → **PAY**; cutting item → **SEND TO CUTTING** (the "pay now" variant is a secondary row *"Take money now"* that the owner can turn off in settings). Credit, discount, price group, order type, future date live behind **⋯ More** on the cart and can each be disabled per role.
- Remove a line = tap ✕ → the line turns grey with **Undo** for 5 s. No "Clear cart?" dialog; "✕ Start again" asks once with a big red/green pair.

### 4.3 Pay sheet (replaces the accountant form)

```
   To collect      ₹ 630
   [ 💵 Cash ]  [ 📱 UPI ]  [ 💳 Card ]        ← 3 big tiles; others behind "Other"
   Cash given:  [ 500 ] [ 1000 ] [ 2000 ] [ exact ]  [keypad]
   Change to give back     ₹ 370   (big, orange)
   ┌─────────────────────────────────────────┐
   │   ✅  DONE & PRINT                        │
   │   ✅  DONE, NO PRINT                      │
   └─────────────────────────────────────────┘
```
- Account selection and cheque go under *Other* (owner can hide entirely). Paying in several ways is **➗ Multi-pay** beside it, or cash short of the total and then another method (2026-12-15, modules/payments.md §3c). Words: "Cash given", "Change", "Done" — never "Tendered", "Account", "Finalise".
- **+ Discount** under "To collect" (2026-12-30, `simple/SimpleDiscount.tsx`): money or % off the whole bill, by keypad or chip, with the new total before Apply; the cart then shows it above the total. For `pos.discount` only (others see a discount already on the bill); the person's maximum discount is checked on saving. New bills and orders from the cart, not when collecting for an order already sent.
- **Discount while ordering** (2027-01-01): the same window opens from the cart, so an order can carry it, and from an item's window for that item alone: money or % off the price of each piece / kg, so it follows the quantity. A cart emptied item by item starts the next bill without the old discount.
- After Done: full-screen **green tick + "Change ₹370" + token number in 64 px**, auto-closes in 4 s or on tap, so the helper can read the change amount to the customer.

### 4.4 ORDERS screen

- Ready tokens on top as **yellow cards with the token number in 48 px**, item, actual kg vs asked kg, amount; one green button **COLLECT ₹556**. Waiting tokens grey below ("At cutting · 6 min"). Billed/delivered collapse into "Done today".
- **Token keypad** at the top ("customer says twelve" → type 12 → card opens).
- **✎ Edit** on a card that is not billed yet opens the order in the cart; SAVE ORDER keeps the token (docs/43 §3.3).
- Cancel is behind the card's ⋯, asks with a red/green pair and a reason chip list (no typing).

### 4.5 Literacy and ageing aids (both modes)

- **Language**: add a light i18n layer (`src/lib/i18n`, JSON per language, `t()` hook) and translate the POS strings first: English, Malayalam, Hindi (the demo stall is in Kakkanad). Owner sets the business default; each user can override. The rest of the app can follow later.
- **Text size**: Normal / Large / Extra large (CSS variable on the POS root; Large bumps body to 18 px and buttons to 64 px). Stored per user.
- **Colour + icon for every state**, never colour alone: green = money/confirm, yellow = waiting for you, grey = waiting for someone else, red = danger only.
- **Sound**: chime when a token becomes ready (already pushed via Realtime), short tick on add-to-cart, optional **spoken total and change** through the Web Speech API ("Three hundred seventy rupees change"), off by default.
- **No required reading to recover**: every destructive action is Undo-able or confirmed by a two-button red/green dialog with an icon.
- **High contrast** toggle and ≥ 4.5:1 contrast on all text; no 11 px text anywhere in Simple mode.
- **Guided first use**: a 5-step overlay (tap a product → see it in the cart → tap Pay → cash given → Done) the owner can replay from More; and a **Practice mode** flag that bills into a sandbox register so a new helper can try without touching real sales.

## 5. Delivery plan

| Phase | Scope | Touches | Done when |
|---|---|---|---|
| **S0 · Measure** (½ day) | Pick three tasks (sell 2 kg broiler for cash; send a cutting order and collect it; keep a bill for later and resume). Count taps and readable words today; watch two real cashiers if possible. | docs only | Baseline numbers in this doc |
| **S1 · Split the monolith** — ✅ done 2026-10-29 (`types.ts`, `useCart.ts`, `useOrdersLive.ts`, `PosCatalog`, `CartLines`, `CartFooter`, `Sheet`, `CustomerSheet`, `SettleOrderSheet`, `DoneSheet`, `BillsAndOrdersSheet`; `PosScreen.tsx` 2,796 → 1,326 lines, submit / settle handlers still inline) | Extract from `PosScreen.tsx`: `useCart()` (lines, customer, discounts, totals), `useOrders()` (pending/parked + live refresh), `useSubmit()` (idempotent submit, done state); presentational pieces `Catalog`, `CartLines`, `CartFooter`, `PaySheet`, `OrdersDrawer`, `DoneSheet`. No behaviour change; existing tests pass. | `src/components/pos/*` | Classic screen pixel-identical; `pnpm typecheck && pnpm test` green |
| **S2 · Classic quick wins** (1–2 days) | Plain words (P3), 44 px minimum targets, hotkey legend hidden on touch devices, pay sheet reordered (3 big methods, Other), product photos on tiles, ₹500 chip, variant picker sheet instead of chips. | same | Owner review on a tablet |
| **S3 · Simple mode shell** — ✅ done 2026-10-29 (`components/pos/simple/*`: `SimplePos` bottom bar ORDERS / SELL / MORE, `SimpleCatalog` picture tiles, `SimpleCart` one primary button + Undo, `QtySheet` keypad and chips; setting *Sell screen* in Settings → Business; per-device override is a cookie set from More / the Classic header, not a `users.settings` column; ORDERS is a first cut, S5 finishes it; Pay and Done still use the Classic sheets until S4) | Setting `businesses.settings.pos.ui_mode = "classic" \| "simple"` (Settings → Business → POS & billing) and per-user override (`users.settings.pos_ui_mode`); `/pos` renders `SimplePos` or `ClassicPos` over the same hooks. Bottom bar, SELL screen, quantity sheet with keypad + chips, single primary button, Undo on remove. | `components/pos/simple/*`, settings page, permissions unchanged | Direct sale end-to-end on a 10" tablet in ≤ 4 taps |
| **S4 · Simple pay + done** — ✅ done 2026-10-29 (`simple/SimplePaySheet.tsx`: same props and payments array as `CollectPaymentModal`, three method tiles + Other, Cash given chips/keypad, change in 36 px, wallet toggle, pay-later; `simple/SimpleDone.tsx`: full-screen green, Give back in 84 px, token in 120 px, 8 s auto-close / 15 s with change; also used for order collect via `SettleOrderSheet simple`) | Pay sheet per §4.3, full-screen Done with change and token, receipt print unchanged. | `simple/PaySheet`, `simple/Done` | Cash and UPI sale verified; change shown correctly incl. `round_to_whole` |
| **S5 · Simple ORDERS** — ✅ done 2026-10-29 (`simple/SimpleOrders.tsx`: token keypad filter, Ready / Paid-hand-over / At-the-station sections, 48 px token, age and late flag, one COLLECT or HANDED OVER button, ⋯ → cancel sheet with reason chips and a red/green pair; per-line asked vs actual kg not shown — `pendingOrders` carries only the items summary) | ORDERS screen per §4.4, token keypad, collect-and-print, cancel with reason chips; Realtime refresh reused. | `simple/Orders` | Order → KDS weight → collect verified on two devices |
| **S6 · Language + size + sound** — ✅ done 2026-10-29 (`lib/i18n`: `core.ts` server-safe `translate`/`LANGS`, `index.tsx` `I18nProvider`/`useT`, `ml.ts` + `hi.ts` ≈ 130 strings keyed by the English text; language = device cookie › user's language › Settings → Business → Sell screen language › English; text size Normal / Large / Extra large as CSS zoom on the POS root; `lib/pos-sounds.ts` Web Audio tick on add + chime on ready, Web Speech spoken change / total off by default; all set under More; contrast audit not done) | i18n layer, Malayalam + Hindi POS strings, text-size setting, chimes, optional spoken total; contrast audit. | `lib/i18n`, `simple/*`, `settings/users` | All Simple-mode strings translatable; Large size usable at arm's length |
| **S7 · Guidance + practice** — ✅ done 2026-10-29 (`simple/SimpleGuide.tsx`: five cards, auto once per device (`pos_guide` cookie), replay from More → Show me how, last card offers practice; practice mode (`pos_practice` cookie, More toggle, amber banner): the sheets and Done run as for a real sale but `practiceSubmit` never calls the server — no bill, stock or money; real orders on ORDERS are blocked with a notice; Done shows the watermark and hides Print. Differs from the plan: client-side, not a sandbox register, so nothing is written at all) | First-use overlay, Practice mode (sandbox register, watermark on receipts), More screen. | `simple/Guide`, `services/register.ts` (sandbox flag) | A new helper completes the three S0 tasks unaided |
| **S8 · Field test** (1 week elapsed) | Two shops, Simple mode on, collect tap counts, errors, cancellations vs S0. Fix the top five findings. | — | Tap count ≤ baseline − 40 %; zero accounting words on screen |

Order of value if time is short: **S1 → S3 → S4** gives a usable Simple direct-sale screen; S5 completes the chicken-stall loop; S6 is what actually unlocks the non-English helper.

**Weigh at the counter (2026-11-06):** ORDERS cards of orders still at the station carry **⚖ WEIGH** when the cashier holds `kitchen.confirm_from_counter` — the big button when the kitchen has only a printer (station *Printer only*, `pendingOrders.noScreen`), beside COLLECT otherwise. `simple/SimpleWeighSheet.tsx`: one row per kitchen item, keypad and ½ / 1 / 1½ / 2 kg chips, ✓ CONFIRM per item (counter confirmation → ready), then ✓ READY — COLLECT. Also fixed: the bottom-bar labels wrapped on a 375 px phone.

**After S7 (2026-10-29):** a *Kept for later* chip on SELL opens the parked bills (ORDERS badge counts them); the cash register opens and closes from More in big type (`simple/SimpleRegisterSheet.tsx`: keypad for the opening cash; note counting with + / − or a typed total, Should be / Counted / Short-Extra, red-green confirm) — same `openRegister` / `closeRegister` actions and permissions as `/register`.

## 6. Decisions to confirm with the owner

1. Simple mode is the **default for new businesses**, Classic stays for existing ones until they switch? (Recommended: yes.)
2. Languages for the first release: Malayalam + Hindi, or also Tamil / Kannada?
3. Should "Take money now" (advance on a cutting order) exist in Simple mode at all, or is "pay when ready" the only path?
4. Is a **counter scale** (Web Serial, Chrome/Edge) wanted on the POS tablet, or only at the cutting station as today?
5. Do helpers get their **own login with a PIN** (4 digits, big keypad) instead of email + password? This is a one-day addition to the login screen and matters more than anything above for a helper who cannot type.

## 7. Non-goals

- No change to documents, stock, payments or kitchen services; everything stays behind the same `action()` wrappers.
- No new permissions: Simple mode respects `pos.discount`, `pos.edit_price`, `sale.credit_sale` etc. by hiding what the role lacks.
- Not a customer-facing screen (that is the customer display in modules/sales.md).

## 8. Orders, sales and the register (2027-01-01)
The Simple screen has a fourth tab, SALES, an ORDER button when the shop uses it, coloured order cards, and the cash register opening by itself when it is needed before billing. All of it is on the Classic screen too. See docs/43.
