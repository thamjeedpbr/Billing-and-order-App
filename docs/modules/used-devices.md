# Module — Used devices (buy and resell second-hand phones)

Optional module **`used_devices`**: enabled with `businesses.enabled_modules.used_devices`, and the plan must allow it. It needs **serials** (product_serials, modules/products.md §Serial numbers). **Repair** is optional; it is used for refurbishing.

Source: Quikpair `UsedDevice`, `UsedDeviceReturn`, `UsedDeviceController`, `UsedDeviceReturnService`, `UsedDeviceProfitService` and `src/pages/used-devices/*`.

What changes from Quikpair: Quikpair keeps used phones outside stock, purchases and sales (its own money columns, no GST, no stock value). Here a used phone is an **ordinary serialised stock unit with its own cost**. It is bought on a purchase document and sold on a normal sale. So stock value, P&L, GST, the ledger, the day book and commissions all work without extra code.

## Concepts
| Term | Meaning |
|---|---|
| **Used device** | One phone. It is one `product_serials` row (its IMEI) plus a `used_device_details` row with grade, condition, photos, seller ID and asking price. |
| **Used product** | The product that the serial belongs to. Two styles, chosen in Settings › Used devices:<br>• **Generic** (default): one product per brand, e.g. "Used mobile – Apple". The model, storage and colour live on the device.<br>• **Per model**: e.g. "iPhone 13 128GB – Used", for shops that want stock counts per model.<br>Both are normal products with `is_used = true`, `enable_serial_numbers = true`, and no fixed purchase price. |
| **Buy** | A **`purchase` document** with `sub_type = 'used_buy'` and number series `UD-{fyy}-{seq}`. The seller is the contact. A contact can be both customer and supplier, so the walk-in seller becomes a contact with name, mobile and ID. It is received immediately. |
| **Grade** | A / B / C / D, with labels the business can edit (Like new, Good, Fair, Faulty). It is suggested from the condition answers and staff can change it. |
| **Refurbish** | Work done on the phone before resale. It is an **internal repair job** (modules/repair.md) when Repair is on, otherwise a simple "Add refurbish cost". Either way the cost **adds to the serial's cost**. |
| **Asking price / minimum price** | The asking price fills in the POS price. Selling below the minimum needs `used_devices.sell_below_min`. |

## Device life
```
bought (in_stock) ─► in_repair (refurbish) ─► in_stock (listed) ─► sold
        │                                             │              │
        └──────► returned to seller (purchase return) ◄┘              └─► buyer return → in_stock (relist) / returned (kept aside)
```
Serial status carries the state: `in_stock`, `in_repair`, `sold`, `returned`, `scrapped`. `used_device_details.listed` controls whether the phone appears for sale. An unlisted phone is in stock but hidden from the POS search, for example while waiting for a refurbish.

## Features
1. **Buy a phone** (EditorLayout, F2 on the list; also "Buy phone" on the POS more-menu). **One save, one transaction.**
   - **IMEI** (scan or type):
     - 15 digits and a Luhn check for phones. "Not a phone" turns the check off, e.g. for tablets without IMEI or laptops.
     - **Duplicate check across the business.** If the IMEI is already in stock, saving is blocked. If we sold it before, a "We sold this on …" note appears with a link, and saving is allowed.
     - IMEI 2 and serial number are optional.
   - **Device:** brand → product (generic or per model), model, storage, RAM, colour, battery health %, and what came with it (box, bill, charger, cable).
   - **Condition checklist:**
     - About 24 yes/no questions in four groups (Health, Functional problems, Screen/body, Accessories), seeded from Quikpair's list and editable in settings.
     - The grade is suggested from the answers (each question has a weight); staff can override it.
     - Remarks.
   - **Photos:** front, back and sides, camera first, saved as `attachments` with `kind = 'used_device'`.
   - **Seller:**
     - Pick or add a contact (name, mobile, address).
     - **ID proof:** type, number and a photo. It is required unless Settings › Used devices says otherwise.
     - It is stored on **this device** as `attachments` with `kind = 'id_proof'` on the device, and also linked to the contact.
     - A declaration tick: "I am the owner of this device", printed on the buy slip.
   - **Price paid**, and payment to the seller now (cash / UPI / bank, with the account), or later (left as due on the purchase).
   - **Asking price, minimum price** (default = paid × (1 + setting margin %)), and a **List for sale now** tick.
   - **Margin scheme** tick (India, see Tax). The default comes from settings; it is off if the seller has a GSTIN.
   - **Save does all of this in one transaction:**
     - creates the contact if it is new;
     - creates the `used_buy` purchase with one line (the product, qty 1, the price, the serial);
     - receives it, which creates the serial and a stock layer at the price paid;
     - creates the details row;
     - links the photos (they are uploaded first to a staging area and attached on save);
     - records the payment and its allocation.
     If any step fails, nothing is saved (unlike Quikpair, which made separate calls and hid their errors).
   - Prints the **buy slip**: seller, ID, IMEI, condition, price, declaration and signature line.
2. **Used phones list** (PageHeader + Toolbar + InfiniteTable):
   - Tabs with counts: **In stock** · Not listed · In repair · Sold · Returned / sent back.
   - Columns: brand / model / storage, IMEI, UD no. and date bought, **seller** (name → contact page, mobile, and a Paid / Part paid / Unpaid badge with what is still due; with `view_seller`), **buyer** on the Sold tab (name → contact page, the bill, Paid / Owes ₹x), grade, days in stock, cost (with `view_buy_price`), asking price, status.
   - Row "···" menu: Open · **Pay seller ₹x** (when due, `used_devices.buy`) · **Collect ₹x from buyer** (when the bill is due, `sale.add_payment`: the same payment sheet as the Sales list) · Price tag · Buy slip (`view_seller` or `buy`) · Edit details (`used_devices.edit`, opens the phone with `?do=edit`).
   - Filters: brand, grade, days in stock, price range (asking), location, **seller paid / part paid / unpaid** and **buyer owes / part paid / paid** — all in the URL (`tab · q · brand · grade · days · min · max · loc · sellerPay · buyerPay`; an old `due=1` link still means "seller still due"; `cleanDeviceFilter` / `listDevices`).
   - Search by IMEI, model, UD no., seller name / mobile or buyer name / mobile; the **Scan** button reads an IMEI barcode with the camera (`components/shared/CameraScan.tsx`).
3. **Device page** (RecordHeader, then one page of cards — no tabs):
   - Header: model, IMEI, grade pill, status; actions **Sell on POS**, Add refurbish cost / Send to repair, List / Unlist, **Pay seller ₹x**, Edit details, Edit price paid, Buyer return, Return to seller, Cancel buy, one **Print** menu (Buy slip — seller copy · Bill — buyer copy, when sold · Price tag with a number of copies, `?qty=`) and one **Send** menu (the shared WhatsApp / SMS dialog, `WhatsAppSendModal`: to the buyer with the bill link, to the seller with the buy-slip link, or the phone's details to a customer; the texts come from Settings › Share messages › "Used phone: …"). `?do=edit` / `?do=pay` opens that dialog on arrival.
   - **Details**: specs, and **every condition answer grouped** — Yes (problem found), No (checked, fine), Not checked (folded).
   - **Price**: asking / minimum, price paid, refurbish, cost, profit; links to the buy and the bill (buyer → contact page).
   - **Payments** (`used-devices-money.ts devicePayments`): every payment to the seller on the buy (date, amount, method, who, reference / note) with total / paid / still to pay — with `view_buy_price` or `buy`; every payment from the buyer on the bill (the whole bill's figures, it may hold other items). A return's credit counted in "paid" is called out.
   - **Returns** (`deviceReturns`): buyer returns (credit notes) and returns to the seller (debit notes) of this IMEI — number (→ its bill / buy), date, value, money back (wallet / let go), fee kept, condition, who, a **Reversed** badge, and **Reverse** on the newest live one (`reverseUsedReturnTx` → `cancelReturnTx`; keys `sale.return.delete` / `purchase.return.delete`). Reversing a buyer return puts the phone back on its bill as sold (off sale) and takes back wallet money (refused once spent); reversing a return to the seller brings it back in stock, not listed.
   - **Seller** (with `view_seller`): name → contact page, mobile, ID proof and an **ID verified** badge with who / when, and Mark ID verified / Undo. The tick is kept on the contact (`contacts.id_verified_at / id_verified_by`, shared with rentals), so it holds for that seller's next phone; the buy also copies the ID type / number onto the contact when it has none.
   - **Photos & ID proof**, then **History** (`product_serial_events`, incl. `return_reversed`).
4. **Refurbish:**
   - **With Repair on:** "Refurbish" creates an internal job (contact = "Own shop", `is_internal`, `serial_id` = this phone). The serial goes to `in_repair`. When the job is delivered, its **part cost plus any labour cost entered** is added to the serial's cost. The serial goes back to `in_stock`. The parts leave stock as `refurbish_out` ("used in a refurbish" in stock history), not `adjustment_out`, so the P&L does not count them as a stock loss: their cost reaches cost of goods when the phone sells. A labour (service) line adds what it costs the shop — the service item's cost price, usually 0 because staff are paid through salaries — not its sale price (review H8).
   - **Without Repair:** "Add refurbish cost" takes an amount, a note and how it was paid (paid now from an account, or a supplier bill). It writes a **cost adjustment** on the serial's stock layer.
   - Either way: `used_device_details.refurbish_cost` += the amount, and the layer's `unit_cost` += the amount. This uses a new stock helper, `addCostToLayer` (docs/06 §16). The cash side, if any, is an expense document with category "Refurbish" and `capitalised = true`, so it is **not** counted again in P&L expenses.
5. **Sell:**
   - The POS and the invoice screen work as usual. Scanning the IMEI finds the serial and adds the product with qty 1 and the price = asking price.
   - A price below the minimum asks for `used_devices.sell_below_min` (manager PIN on the POS, as for other overrides).
   - The cost of the line is **this serial's layer cost** (specific identification, docs/06 §4), so profit per phone is exact.
   - The receipt shows "Used device", the IMEI, the grade and the warranty if any (Settings › Used devices › default warranty days, e.g. 7 days checking warranty).
   - Margin-scheme phones are taxed on the margin (Tax below).
6. **Returns:**
   - **Buyer brings it back:** a normal sales return. The serial goes back to `in_stock` (relist) or `returned` (kept aside). The refund goes to cash, the account or the wallet; a restocking fee is a line on the credit note. This reuses modules/returns.md.
   - **Back to the seller** (the seller wants it back, or it was stolen): a **purchase return** of the `used_buy`. The serial becomes `returned`. The seller refunds what they were paid, or it is set off against their due.
   - **Built (2026-11-13), "Buyer return" on the device page of a sold phone** (`used-devices.ts buyerReturnTx`, action `buyerReturn`, key `sale.return.create`): a credit note on its sale through `createSaleReturnTx` (stock back into the phone's own batch, GL and margin-scheme tax follow the sales return). **Restocking fee** = a bill discount on the credit note (`meta.restockingFee`), so the shop keeps it as sales income. Money: **hand back now** (needs `sale.return.refund_cash`), **to wallet** (a refund on the note + the same amount received as an advance, note "Wallet top-up"; not for a walk-in sale) or **on account**. **List again** sets `listed` (kept aside when the ID-proof photo rule blocks it), **Keep aside** leaves it in stock unlisted. Condition (good / damaged / not as described) and the note go on the credit note and the phone's history (`buyer_returned`); photos are saved as attachments of kind `return_photo`.
   - **Return to seller (round 2):** a **fee the seller keeps** (`restockingFee`, up to what they were paid) — they give that much less back; it lowers the debit note like a write-off (`meta.restockingFee`) — and the **condition** going back (good / damaged / not as described, on the note and `meta.usedReturn`).
   - **Price tag:** prints on the shop's label template chosen in Settings › Labels › Other labels (sheet or roll, or straight to a TSPL / ZPL label printer — products.md §Labels › Other labels): model, storage / colour, grade, asking price, the IMEI as Code 128 with its digits, UD no.; `?qty=N` copies, `?t=` picks the template for one print. A shop with no templates (or "Built-in layout") keeps the fixed 58 mm tag, where `?qr=1` adds a QR of the IMEI. **Sell on POS** opens `/pos?imei=…` with the phone in the cart. **Send slip** (WhatsApp click-to-chat to the seller's mobile) sends a summary and the no-login slip link `/i/<buy public id>` (the shared-invoice route also serves a `used_buy`: phone, price, paid / still due; no ID number or address).
7. **Police / KYC register:** a report and export of phones bought (date, UD no, seller name, address, mobile, ID type and number, IMEI 1 and 2, model, price), plus who it was sold to and when. Many states ask dealers to keep this; the business prints it monthly.
8. **Settings › Used devices** (`used_devices.settings`):
   - product style (generic / per model);
   - condition questions and their weights;
   - grade labels and the score ranges for each grade;
   - ID proof required (yes / no);
   - default margin % for the asking price, and the minimum price rule;
   - default warranty days on resale;
   - margin scheme on by default;
   - buy-slip declaration text.
   (The price tag uses the labels engine — Settings › Labels picks its template; the fixed 58 mm layout is the fallback.)

## Tax (India) — to confirm with the business's CA
- **Margin scheme** (CGST Rules, rule 32(5)): for second-hand goods bought from an unregistered person with no input tax credit taken, GST is charged on **sale price − purchase price** only. If the margin is negative, no tax is due.
  - Implementation: the serial carries `margin_scheme = true`, copied from the buy.
  - On the sale line: `taxable_value = max(0, price − serial_cost_at_buy)`, and the tax is worked out on that.
  - The invoice shows "Second-hand goods — tax on margin" and does **not** show the tax as a separate line to the buyer.
  - Refurbish cost is *not* part of the purchase price for this rule. It stays in our cost for profit, but the tax base uses the price paid to the seller (`used_device_details.buy_price`).
- A seller with a GSTIN who issues a tax invoice: the purchase is normal (input credit), and the sale is normal.
- GSTR-1: margin-scheme sales are reported at the taxable value (the margin). The existing GST report reads the line's `taxable_value`, so no special case is needed.

## Money & stock rules
- **Stock value** includes used phones at their cost (price paid + refurbish).
- **Payment to the seller** is a normal supplier payment allocated to the `used_buy` purchase. An unpaid purchase shows in supplier dues.
- **Deleting a buy** is not allowed. Cancel it instead (purchase cancel → stock reversed), only while the serial is still `in_stock` and has no refurbish cost. Otherwise use Return to seller.
- **Edits after sale:** the price paid can be changed only while the serial is unsold (it changes the layer cost). After the sale it is read-only (a Quikpair bug allowed this).
- **Commission:** sales of used phones are ordinary sales, so commission rules apply. A rule can be limited to used products (rule filter `product.is_used`).

## Permissions (`used_devices.*`)
| Key | What it allows |
|---|---|
| `used_devices.view` | List and device pages |
| `used_devices.buy` | Buy a phone (creates the purchase) |
| `used_devices.view_buy_price` | See price paid, cost and profit |
| `used_devices.view_seller` | See the seller and ID proof |
| `used_devices.edit` | Edit specs, grade, condition, asking price; list / unlist |
| `used_devices.edit_buy_price` | Change the price paid while unsold |
| `used_devices.cancel_buy` (dangerous) | Cancel a buy |
| `used_devices.refurbish` | Refurbish / add refurbish cost |
| `used_devices.sell_below_min` | Sell under the minimum price |
| `used_devices.return_to_seller` | Purchase return to the seller |
| `used_devices.upload_photos` | Add or remove photos (checked on the server, unlike Quikpair) |
| `used_devices.settings` | Settings › Used devices |
| `used_devices.report` · `used_devices.kyc_register` | Reports; the buy register with ID details |

Selling uses the normal `sale.*` and `pos.*` keys. Default roles: Manager gets all except cancel_buy. Cashier gets view, buy, edit and upload_photos (no view_buy_price, no view_seller).

## Reports (group "Used devices")
Built (round 2; since 2026-11-28 on the shared report screen `/reports/used-devices`, the old address redirects): one page `/used-devices/reports` with period presets (this month · last month · this year · all · custom), a search (IMEI, model, UD / bill no., seller, buyer) and a status filter on **All phones**; CSV (`/used-devices/reports/export`, needs `report.export`) and Print (`/used-devices/print/report`) of the view on screen through the reports engine's `toCsv` / `ReportTable` (`used-devices-report-table.ts`).

| Report | Rows / figures |
|---|---|
| All phones | Every phone bought in the period: seller, price paid, paid to the seller, seller due, buyer, sold for, collected (the phone's share of the bill's payments), buyer due, profit. Totals **paid to sellers** and **collected from buyers** |
| Seller / buyer dues | As of now: used buys not fully paid (we owe the seller — needs `view_buy_price`) and bills with a used phone still due (the buyer owes) |
| Used stock | In-stock phones: model, grade, days in stock, cost, asking price, expected profit; totals and age buckets |
| Profit per device | Sold in period: bought, refurbish, sold, profit, margin %, days to sell |
| Bought / sold | By day / month: count and value bought, count and value sold |
| By brand / model | Count, average buy, average sell, average profit, average days to sell |
| Buy register (KYC) | As in feature 7 |
| Margin-scheme sales | Sale value, purchase value, margin, tax on margin (for GST filing) |

## Data model
```sql
-- products: is_used boolean not null default false
-- product_serials gains: margin_scheme boolean not null default false (see modules/products.md §Serials)

create table used_device_details (
  serial_id bigint primary key references product_serials(id),
  business_id bigint not null references businesses(id),
  purchase_document_id bigint not null references documents(id),   -- the used_buy
  seller_contact_id bigint not null references contacts(id),
  model text, storage text, ram text, colour text,
  battery_health int,                                -- %
  included text[] not null default '{}',             -- box | bill | charger | cable | cover
  condition jsonb not null default '{}'::jsonb,      -- {question_key: true|false|null}
  condition_score int,
  grade text,                                        -- A | B | C | D
  remarks text,
  buy_price numeric(18,4) not null,                  -- price paid to the seller (margin-scheme base)
  refurbish_cost numeric(18,4) not null default 0,
  asking_price numeric(18,4),
  min_price numeric(18,4),
  listed boolean not null default true,
  id_proof_type text, id_proof_number text,          -- the image is an attachment (kind id_proof, entity used_device)
  declaration_accepted boolean not null default false,
  created_by bigint not null references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz
);
create index used_device_details_listed_idx on used_device_details (business_id, listed);

create table used_device_questions (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  category text not null,                            -- health | functional | screen_body | accessories
  key text not null, label text not null,
  bad_answer boolean not null default true,          -- which answer is the defect
  weight int not null default 1,
  sort_order int not null default 0, is_active boolean not null default true,
  unique (business_id, key)
);
```
- Documents: `sub_type = 'used_buy'` on `purchase`. The number sequence `used_buy` is `UD-{fyy}-{seq}`.
- Attachments: rows in the new `attachments` table (doc 25 M0) with entity `used_device` (serial id), kinds `used_device` and `id_proof`; the ID proof is also linked to the contact (entity `contact`).
- Expenses: `documents.capitalised boolean` on expense documents whose cost went into stock (refurbish without Repair).

## Services & actions
- `services/used-devices.ts`:
  - `buyDevice(input)`: the one-transaction buy described above.
  - `updateDetails`, `setListed`, `addRefurbishCost(serialId, amount, payment)`.
  - `startRefurbish(serialId)`: creates the internal repair job.
  - `returnToSeller(serialId, refund)`, `cancelBuy(serialId)`.
- `services/stock.ts` gains `addCostToLayer(layerId, amount, reason, docId)`: it raises the remaining-quantity cost of one layer and writes a `cost_adjust` movement. It is refused if the layer is fully consumed.
- `services/serials.ts` (from M0): `findByImei`, `serialHistory`.
- POS: the IMEI lookup in the product search (from M0) returns used serials, showing grade and asking price.

## Tests (`tests/used-devices.test.ts`)
- Buy a device: purchase, receipt, serial in stock, layer at the price paid, details, payment. Make one step fail and check that nothing is saved.
- A duplicate IMEI in stock is refused. A previously sold IMEI is allowed, with a warning.
- Luhn check: a wrong 15-digit IMEI is refused when the device is a phone.
- Refurbish: an internal job with a ₹1,500 part → serial cost = paid + 1,500, and nothing is billed.
- Sell at the asking price: the line cost equals the serial cost, and profit is exact.
- Margin scheme: sold 12,000 against a 10,000 buy → taxable 2,000. A sale below the buy price → taxable 0.
- Below minimum without permission → refused.
- Buyer return (relist) → serial back in stock. Return to seller → purchase return, and the serial becomes `returned`.
- The price paid cannot be edited after the sale. `cancel_buy` is blocked after a refurbish.
- Tenant isolation on serial, contact and product ids.
- Round 2 (`tests/used-parity2.test.ts`): list payment states and filters (and what each permission hides), the Payments card, reversing a buyer return from the phone (cash and wallet; refused once sold again), the seller's restocking fee and reversing a return to the seller, ID verified on the contact, the phones report totals / search / status, the dues view, the CSV table, the used-phone share texts.

## Buy screen (round 2)
- **Scan** next to the IMEI reads the box barcode with the camera (BarcodeDetector; where the browser lacks it — iPhone Safari, Firefox — the dialog says so and the number is typed or scanned with a scanner).
- A picked seller's **ID proof on file** (contact + earlier buys) is shown; the newest is copied onto the new phone unless **Update ID proof** takes a new photo. **I checked the ID proof** sets ID verified on the contact.
- The payment to the seller takes a **reference** and a **note**.

## Device types (any device, docs/30 §1, 2026-11-27)

Settings › Used devices › Device types (`settings.used_devices.deviceTypes`, normalised by `cleanDeviceTypes` in `services/used-devices-config.ts`; Phone always kept, hidden types stay for old rows). Each type: name, icon, main number (IMEI — 15 digits, checked — or any serial), its label and an optional second number, spec boxes (text / pick one / number with unit; storage, RAM, colour and battery map to the old columns, the rest go to `used_device_details.specs`), its own condition checklist or the main one, "came with" chips, the product word ("Used laptop – Dell"), an asking margin, and "before you pay" checks: data wiped and accounts removed (required to save), checked it isn't reported stolen (both stamped in `used_device_details.checks`). Buy asks for the type first; lists, slips, the register and reports show the type and its spec line. A type in use can't be removed or re-keyed.

**Trade-in from the POS:** with a customer picked, the "Trade-in" chip opens Buy with their mobile filled in and returns to the POS after saving. The buy is its own purchase (pays the customer); setting it off against the bill is later (docs/30 §6).

## Quikpair parity (2026-12-10)
- **Bought on** date on the buy form (never in the future). An **All** tab; sold devices show what they sold for.
- Edit details also corrects the seller's ID type, number and address (needs `used_devices.view_seller`): the buy slip and the buy register follow, and the change is in the activity log.
