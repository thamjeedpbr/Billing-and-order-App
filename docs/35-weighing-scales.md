# 35 — Weighing scales (label scales)

Optional module `scales` ("Weighing scales (label scales)", Settings › Modules; on by default for the **Supermarket** shop type). When it is off nothing changes: products have no scale fields, the menu has no Weighing scales group, and scale labels still scan as before (docs/modules/products.md › Weighing-scale labels).

## 1. How it works in a shop

1. A product such as tomato, chicken or a fresh item is marked **On the scale**. It gets a **scale code** (PLU), a short number typed on the scale's keypad or held on a hot key.
2. The scale must know each code's name and price per kg (or per piece). This app sends that list to the scale in one of three ways (§3).
3. The customer or staff weighs the item, presses its code, and the scale prints a label. The label's barcode holds the prefix, the item code (the PLU) and the weight or the price (Settings › Labels › Weighing-scale labels: prefix 21–29, item digits, value digits, decimals, weight or price).
4. At the counter, scanning the label finds the item **by its scale code first**, then by SKU, then by barcode, and adds the weight (or price ÷ price per kg).

## 2. Data

- `products.on_scale` (bool) and `products.scale_shelf_days` (use-by days printed on the label). `variations.scale_plu` (text, digits without leading zeros), unique per business among live variations (`variations_scale_plu_uq`). The PLU lives on the variation so the label finds the exact item; the product form sets it for single products, and the Scale items screen sets it for every variation.
- `businesses.settings.scales`: `{ pluStart (first code given out, default 1), autoSend (send price changes by themselves, default off) }`.
- `scale_devices`: one row per scale — name, section, brand / model (free text), location, connection `file | folder | tcp`, IP / port, folder path, price group (which price the scale shows), categories (an empty list means every scale item), `settings` (file layout and network template), `sent_snapshot` (code → fingerprint of what the scale holds), last sent / status / error. Soft-deleted.
- `scale_jobs`: sends and tests waiting for the shop PC — kind `send | test`, mode `all | changes`, payload (the bytes, base64), item count, the snapshot the scale will hold after the send, status `queued → sent → done | failed | cancelled`, attempts, last error, scale's reply. Local to each database, never synced (like `print_jobs`). Cleaned by `services/db-cleanup.ts`.
- Migration `0075_weighing_scales.sql`.

## 3. Connections

| Connection | What happens | Who does it |
|---|---|---|
| **Export file only** (`file`) | Scale items › Export downloads the file (CSV with BOM, `;`, tab, or fixed width), which the person imports into the scale maker's software. | The person |
| **Folder on the shop PC** (`folder`) | Send writes the whole file into a folder that the scale software watches or imports from (`.part`, then renamed, so the software never reads a half file). The folder must already exist and be an absolute path. | The shop PC (desktop app or print agent) |
| **Network** (`tcp`) | Send opens the scale's IP and port and writes one line per item, built from a template copied from the scale's manual; it can wait for a reply after each line (ACK `0x06` is good, NAK `0x15` fails the send with the line number). | The shop PC |

Each brand speaks its own protocol, so the app invents none of them. The file layout is a list of columns. The network lines are templates:

- Placeholders: `{plu} {itemcode} {name} {price} {cents} {unit} {weighed} {shelf} {tare} {sku} {category} {index} {count}`. `{x:N}` pads to N characters: zeros for numbers, spaces for text. A number too long for N keeps its last N digits.
- Escapes: `\xHH`, `\t`, `\r`, `\n`.
- Template fields: header line, item line, delete line (sent first for codes the scale holds that are no longer on it; left empty means nothing is deleted), footer line, line ending, encoding (`latin1`: other letters become `?`; or `utf8`), wait for reply, reply timeout, delay between lines.
- Unknown placeholders are refused on save. A network scale needs an IP, a port and an item line.
- The device form shows a live preview of the file or lines with sample items.

## 4. Sending

- **Send changes** sends only items whose fingerprint (name | price | weighed or counted | shelf days | tare) differs from `sent_snapshot`, plus delete lines for removed codes. A scale that has never been sent to gets everything. **Send all** resends everything. A folder scale always gets the whole file.
- Changing a scale's price group, categories or connection clears its snapshot and cancels its queued sends.
- Sends are queued and the location's live channel is notified (`notifyLocation`), so the shop PC picks them up at once:
  - Desktop app: `desktop/src/scale-agent.ts` runs after each print round.
  - Web print agent (`BOPA-…` key): `/api/scales/jobs/claim` and `/api/scales/jobs/[id]/ack`.
  - `/api/print/run` also runs scale jobs (`lib/scales/run.ts runQueuedScaleJobs`).
- A good send records the snapshot. A failed one records the error and is retried after a minute, at most 3 attempts. A claim that was never acknowledged is re-issued after 3 minutes.
- **Setup D** (one shared database for every shop): a PC claims only the scales it can reach. A network scale's port must answer, and a folder scale's folder must exist. This is checked once every 20 seconds.
- **Test connection** opens the port (or checks the folder) and sends nothing.
- **Automatic sending** (Scale settings › "Send price changes by themselves") runs when the shop PC asks for work:
  - Each connected scale with changes waiting gets a "changes" send, at most once a minute.
  - Never while a send is still waiting.
  - Not again within 15 minutes of a failed send.
  - Never the first send, which is a person's choice.

## 5. Screens (menu › Weighing scales)

- **Overview** `/scales`: items on the scale, items with no code, items with a zero price; a card per scale with what it is waiting for and Send / Test; recent sends.
- **Scale items** `/scales/items`: inline code / shelf days / tare edit, take off, Give codes (fills missing codes from the first code), Add items (search, weighed items first), Export.
- **Scales** `/scales/devices` (+ new / edit with `EditorLayout`).
- **Send log** `/scales/log`: cancel a waiting send, retry a failed one, see the scale's reply.
- **Scale settings** `/scales/settings`: first code, automatic sending, and the scale label barcode (the same setting as Settings › Labels).
- Product form: "Weighing scale (label scales)" group — On the scale, scale code (single products), use-by days. Shown only with `scales.items`; saving without the group leaves the fields alone.

## 6. Permissions

`scales.view` (screens, export), `scales.items` (put items on / take off, codes, product form fields), `scales.send` (send, test, cancel, retry), `scales.manage` (scales, settings). The Store keeper role gets view, items and send. The module gates them all.

## 7. Code

`lib/db/schema/scales.ts`, `lib/scales/{types,items,template,file,run}.ts`, `services/scales.ts`, `app/(app)/scales/**`, `app/api/scales/**`, `components/scales/**`, `desktop/src/scale-agent.ts`. Scanning: `lib/barcode/scan.ts` (PLU first), `services/line-scan.ts`, `services/variation-pick.ts`. Tests: `tests/scales.test.ts`, which covers the file and line building and the change tracking, and runs a full send against a pretend network scale and a temp folder.

## 8. Not done

- No built-in drivers for particular brands (DIGI, CAS, Mettler Toledo, Bizerba…). Use the template from the scale's manual, or the brand's software with the export file or folder.
- No reading of sales totals back from the scale.
- No sending of label layouts, logos or ingredient text.
