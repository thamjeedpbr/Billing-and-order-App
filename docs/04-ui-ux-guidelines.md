> **Status:** general UI notes only. The **tablet POS / orders UI plan** that will actually be built is in [16-pos-tablet-flow-and-ui.md](16-pos-tablet-flow-and-ui.md). Feature scope lives in the module docs.

# 04 — UI / UX Guidelines

The reference UI is AdminLTE + jQuery + DataTables + modals. Functional, but slow, mouse-heavy, and inconsistent. NextPOS UX principles:

1. **Keyboard first.** Every primary flow (POS sale, purchase entry, payment) completes without a mouse.
2. **Never block on a modal for master data.** Any combobox (customer, product, unit, tax) has "＋ Create new" inline, saving in a side sheet, returning focus to the field.
3. **List → Detail → Action.** Lists are server-driven tables with filters, saved views, column chooser, bulk actions, export. Detail is a page (not modal) with tabs. Actions are in one consistent top-right action menu.
4. **Status is visible.** Colour-coded badges: draft (grey), final/received (green), due (red), partial (amber), cancelled (strikethrough grey), quotation (blue), proforma (purple).
5. **Numbers are right-aligned, tabular figures, formatted per business settings.** Currency symbol only in totals.
6. **Responsive**: sidebar collapses to icons < 1280px, to a drawer < 768px. POS works on a tablet.
7. **Dark mode** from day one (shadcn tokens).
8. **Speed feedback**: optimistic updates on cart, skeletons on navigation, toast on save with "Undo" where possible.

## Design system

- **Font**: Inter (UI), tabular-nums for numbers. Sizes 12/14/16/20/24/30.
- **Spacing**: 4px grid. Page padding 24px, card padding 16px.
- **Colours** (Tailwind tokens via shadcn): primary (brand, configurable per business `theme_color`), success (emerald), warning (amber), danger (rose), info (sky), muted greys.
- **Components** (shadcn): Button, Input, NumberInput (money/qty aware), Combobox (async search + create), DatePicker + DateRangePicker (presets: Today, Yesterday, This week, This month, Last month, This FY, Custom), DataTable, Sheet (side panel), Dialog (only for confirm/destructive), Tabs, Badge, Toast, Command (⌘K), Tooltip, DropdownMenu, Kbd.
- **Icons**: lucide-react.
- **Empty states**: illustration + one-sentence purpose + primary CTA ("Add your first product", "Import from Excel").

## App shell

```
┌────────────┬──────────────────────────────────────────────────────────┐
│ Logo/Biz   │  [Location ▼]   ⌘K Search…        🔔  [+ New ▼]  [User] │
│            ├──────────────────────────────────────────────────────────┤
│ Dashboard  │  Breadcrumb / Page title                    [Actions]   │
│ POS  ⚡    │                                                          │
│ Sales   ▸  │  Content                                                 │
│ Purchases▸ │                                                          │
│ Contacts▸  │                                                          │
│ Products▸  │                                                          │
│ Inventory▸ │                                                          │
│ Payments▸  │                                                          │
│ Reports    │                                                          │
│ Settings   │                                                          │
└────────────┴──────────────────────────────────────────────────────────┘
```

- **Location switcher** in top bar sets the active location (stored in cookie); all lists default to it, with "All locations" for admins.
- **⌘K command palette**: jump to pages, search customers/products/invoices by number, run actions ("New sale", "Receive payment from …").
- **[+ New]** global button: Sale, Quotation, Purchase, Contact, Product, Expense, Payment.
- **Notifications**: low stock, dues overdue today, POs pending.

## Navigation map

| Sidebar | Children |
|---|---|
| Dashboard | — |
| POS | opens full-screen POS |
| Sales | All sales · Drafts · Quotations · Sales returns · Shipments |
| Purchases | All purchases · Purchase orders · Purchase returns |
| Contacts | Customers · Suppliers · Customer groups · Import |
| Products | All products · Add · Price groups · Discounts · Variations (attribute sets) · Brands · Categories · Units · Warranties · Print labels · Import |
| Inventory | Stock · Adjustments · Transfers · Opening stock · Stock history |
| Manufacturing | Recipes · Productions · Report |
| Payments | All payments · Payment accounts · Cash register |
| Reports | Grouped: Sales · Purchases · Stock · Contacts · Tax · Profit · Staff · Register |
| Settings | Business · Locations · Tax rates · Invoice numbering · Invoice templates · Users · Roles · Custom fields · Import/Export |

## Page patterns

### List pages
- Toolbar: search (debounced, server), date range, status chips, location, contact filter, "More filters" sheet.
- Saved views (e.g. "Unpaid > 30 days") stored per user.
- Row click → detail page; hover → quick actions (View, Edit, Print, Payment, Return, Duplicate, Cancel).
- Footer: totals row for money columns respecting current filter.
- Bulk: select rows → Print, Export, Cancel, Assign.
- URL holds filter state (`?status=due&from=…`) so links are shareable.

### Detail pages (Sale / Purchase / Contact / Product)
- Header: number, status badge, contact, date, totals; action bar (Edit, Print, PDF, Share WhatsApp/Email, Add payment, Return, Duplicate, Cancel).
- Tabs: Overview · Payments · Returns · Activity (audit log) · Attachments.
- Contact page tabs: Overview · Ledger · Sales · Purchases · Payments · Documents & notes · Stock (supplier).
- Product page tabs: Overview · Variations & prices · Stock by location · Stock history · Purchases · Sales.

### Forms
- Two-column on desktop, single on mobile. Required marked. Inline validation from the Zod schema. Autosave drafts for sales/purchases (every 10 s, local + server).
- **Line-item editor** (sales/purchase/returns): keyboard grid. `Tab` moves right, `Enter` on last cell adds a row, `Ctrl+D` deletes row, `↑/↓` moves rows, product cell = async combobox accepting SKU/barcode/name. Columns: Product · Qty · Unit · Price · Disc · Tax · Total. Sub-total footer with order-level discount, tax, shipping, other charges, round-off, grand total, payments.

## POS screen (the heart)

Full screen, no sidebar. Layout:

```
┌───────────────────────────────┬────────────────────────────────┐
│ [Customer ▼ Walk-in] [Price group ▼]      Register: OPEN  ⏱   │
│ [🔍 Scan / search product ______________________]  F2         │
│ ┌──────── Cart ───────────────────────────────────────────┐   │ Product grid / categories
│ │ # Item             Qty   Price   Disc   Tax    Total  ✕ │   │ (touch mode) or
│ │ 1 Bosch Wiper 22"   2    350     0      18%   826      │   │ recent / featured items
│ │ 2 …                                                     │   │
│ └─────────────────────────────────────────────────────────┘   │
│ Items 2  Qty 3          Subtotal 1,200   Discount [  ]  Tax 216│
│ Shipping [ ]  Round-off 0.40                 TOTAL  ₹1,416.00 │
├───────────────────────────────────────────────────────────────┤
│ [F4 Draft] [F5 Quotation] [F6 Suspend] [F8 Card] [F9 Multi-pay]│
│                        [ F10 CASH — PAY & PRINT ]              │
└───────────────────────────────────────────────────────────────┘
```

Rules:
- Search box always focused. Scanning a barcode that matches exactly one variation adds it instantly (qty +1 if already in cart). Typing shows results in < 100 ms (server search with `pg_trgm`, cached in TanStack Query).
- Price auto-resolves from: contact override → customer group → location default price group → variation default (see business rules). Cashier can change price group only with permission.
- Payment modal: amount tendered keypad, change due, split across methods, "Credit sale" toggle (checks credit limit). `Enter` = confirm.
- Print: receipt HTML (80 mm) opens via `window.print()` or silent print via QZ Tray; optional WhatsApp share button showing public invoice link.
- Register: opening cash prompt on first sale of the day; close register shows expected vs counted by method.
- Suspended sales list (F6) and recent sales (F7) in side sheets.
- Offline: cart survives refresh (localStorage). v2: queue completed sales when offline.

## Dashboard
KPIs (today / this month): Sales, Purchases, Expenses, Gross profit, Receivables, Payables, Stock value. Charts: sales last 30 days, top products, sales by location. Lists: invoices due, purchase dues, low-stock products, expiring stock.

## Accessibility
Radix primitives, focus rings, labels on every input, colour is never the only status signal (icon + text), min 44px touch targets in POS/touch mode.
