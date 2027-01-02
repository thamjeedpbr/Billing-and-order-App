# 41 — QR menu and table ordering

**Status: all steps built, Q1 to Q5 (2026-12-31).** Guests scan a code, order, and pay the staff or online;
every screen rings until somebody accepts, and the guest's phone gets a message (§13 says where the code is). Mock-up: `mockups/qr-menu.html` (clickable: place an order on the phone, hear the
alarm, accept it, see the phone change).

A guest scans the code on a table (or a counter, a room, a parking bay), sees the shop's menu on their own phone, and
orders without an app or a password. Every screen in the shop rings until somebody accepts. The guest's phone then
says it was accepted, and later that it is ready.

## 1. What is already built and used as it is

| Need | What we have |
|---|---|
| An order waiting to be accepted | Draft `sales_order` with `source = 'web'`, shown in Sales › Orders › New |
| The alarm on admin, POS, simple POS and desktop | `components/orders/OrderAlerts.tsx`: rings until answered, on every page (Settings › Order alerts) |
| Accept, reject with a reason, ready time, kitchen tickets | `services/order-flow.ts` (`acceptOrderTx`, `markReadyTx`), `components/orders/useOrderSteps.tsx` |
| Razorpay, checking, webhook, refunds | docs/27 §7d: `lib/store/pay.ts`, `services/online-pay.ts` |
| Pricing, tax and round-off on the server | `priceCart` in `lib/store/orders.ts`, `computeLine` / `computeTotals` |
| Tables | `tables_` and `documents.table_id`; the kitchen ticket prints the table. Managed on QR menu › Tables & codes |
| Several orders of one table on one bill | A known customer's: "Add to today's bill?" when billing. Walk-in orders are billed one by one (§12) |

New: the guest pages, the menu arrangement, codes, tables screen, and push notifications.

## 2. Decisions

1. **Its own optional module `qr_menu`** ("QR menu"), not part of the Online store: a restaurant need not switch on a
   website shop. The Razorpay settings are shared: one account per business, reachable from either module.
2. **An order is the same kind of order** as an online one: `source = 'web'`, `meta.online.channel = 'qr'`, `table_id`
   set. The alarm, Accept, refunds and reports then work without a second path. Places that test
   `enabledModules.ecommerce` to decide "can orders come in from outside" must test either module.
3. **Only chosen products show.** "Show on public menu" is off by default, set on the product form, in bulk from the
   product list, or from Arrange menu. Nothing else about other products can be read from the public pages.
4. **Nobody has to sign in.** A guest may, with a name and a phone number (§6a). Name and phone are each Off / Optional / Must fill. With no phone the order goes on
   the walk-in customer; with one, on the matching or a new customer.
5. **Prices always come from the server.** The phone sends items and quantities only.

## 3. Public menu and its arrangement

- **Products**: on / off, menu name and description (fall back to the product's own), picture, "Sold out today" (back
  on by itself the next day).
- **Categories**: on / off, menu name, order. **Products inside a category**: order. Both by dragging, with up / down
  buttons for a tablet.
- **Page sections**, dragged from first to last, each with its own on / off: *Offers slider* (several pictures that
  slide by, each opening an item or a category, with from / to dates), *Banner* (one still picture), *Shop note*,
  *Search*, *Popular*, *All items*. The shop's name and table stay on top, so a guest always sees where the order goes.
- **Category bar**: top or bottom. It stays in view while scrolling and marks the category being read. At the bottom it
  sits above the cart button.
- **Look**: items **two in a line** (default) or as a list; logo, colours and design in §3b.
- **Made for the phone first**: 360 px wide and up, thumb-sized buttons, cart button always in reach, pictures resized
  for the phone and loaded as they come into view, so it opens fast on mobile data.
- A preview beside the editor shows unsaved changes. Guests see them after Save.

### 3a. Installing it (PWA)

- The guest page is an installable web app: the shop's name, icon and colour on the home screen, opens full screen.
- On the first visit a small sheet offers **Install**, with **Not now** and a close button. Closed, the menu carries on
  and the sheet stays away for 30 days; "Install" remains in the page's foot. Can be switched off in Settings.
- Android and desktop Chrome: our button opens the browser's own install question (only when the browser allows it).
  iPhone: no website can open that question, so the sheet shows the two steps (Share, Add to Home Screen).
- **Which table?** The installed app has no table of its own: opened later from the icon it must not order to last
  week's table. It remembers a scanned table for 4 hours, then shows the menu and asks to scan the code to order.
- One manifest per shop (`/m/<token>/manifest.webmanifest`), so two shops install as two apps.

### 3b. Colours and designs

The public page need not follow the app's blue. Three levels, on **QR menu › Design**:

1. **Colours**: ready-made sets and six pickers (header, buttons, page, cards, text, tint). Text on the header and on
   buttons turns black or white by itself; a warning shows when text is hard to read. They also colour the cart,
   payment and order pages, and the installed app's bar.
2. **Paste a design**: one `<qr-design>` text with colours, CSS, a product card and up to 8 extra blocks (each block
   becomes a section in Arrange menu). Shown in the preview first, with a list of what was removed; live after Save.
3. **Copy the guide for AI**: copies [42-qr-menu-design-guide.md](42-qr-menu-design-guide.md) with the shop's name,
   categories, present colours and uploaded picture names added, to paste into ChatGPT, Claude or any other. The guide
   is the contract: a change to a class or placeholder is a new `version`, and older designs keep working.

The last 10 designs are kept (go back to any), and **Standard design** is always one press away.

**Why no JavaScript.** The page is on the same web address as the staff app and takes payments. A pasted script could
read a signed-in staff member's data or change where a payment goes, and the owner can't tell from looking at it. So:

- HTML is cleaned **on the server** at save by an allow-list parser (the preview's cleaning is only for show); CSS is parsed,
  not searched as text, every selector is kept inside `.qm`, and nothing loads from another website.
- The guest page also sends a Content-Security-Policy that refuses inline scripts, as a second lock.
- Table, names, prices, Add and the cart must stay visible: checked at 360 px in the preview, and the server refuses a
  product card without its name, price and Add.
- A pasted design applies to the menu page only, never the cart, payment or order pages.
- Own permission `qr_menu.design`; every save is in the activity log.

### 3c. Items with variants (Half / Full)

Checked in the code: the product form already has them, in two ways, and both are rows in `variations` with a price each.

| How it was added | Example | On the menu |
|---|---|---|
| Product type **Variable**, an attribute with values | Chicken biryani, Size: Half, Full | Half and Full; there is no plain one |
| **Single** product, More › Variants | Broiler, with Alpha and Shawai | The plain item and each variant; the plain one can be hidden |

- More than one choice: the card says "from ₹180" and shows **Select** in place of Add. It opens a sheet from the
  bottom with the choices, their prices and a number each, and a **Done** button. Exactly one choice: a plain Add.
- Arrange menu lists each choice under its product with its own show and "Sold out today" switches.
- The cart, the alarm, the kitchen ticket and the bill name the choice: "Chicken biryani - Half".
- Half / Full of one dish should be **Variable** without stock counting, or with a recipe; two variants that count stock
  each keep their own.

## 4. Codes

- One code per **table**, or per **area** (Counter, Garden, Room 12, Parking). Area = a row in `tables_` with
  `kind = 'area'`. "Add many" makes Table 1 – 20 at once.
- Each code opens `/m/<token>`; the token names the business (as `publicToken` does) and is not guessable.
- Print: A4 sheet of table cards, one card each, or a label; shop name, table name, "Scan to see the menu and order".
- **New code** makes the old one stop working, for a code that was photographed and misused.
- Switched off: the page says the table isn't taking orders and to ask the staff.

### 4a. Links to share

Tables & codes › **Menu links** (`kind = 'link'`, permission `qr_menu.tables`): a link for WhatsApp, or a printed code without a name.

- It may carry a **price group**, a **sales agent**, both, or neither. Its name is for the staff only.
- With a price group the menu opens at that group's prices. The guest can switch between that group and **Normal price** at the
  top, and also above the category bar when that is at the bottom. No other group is ever sent to the phone. Without one nothing about prices shows. An item
  with no price in the group keeps its normal price.
- The shop works the price out again when the order comes (`prices: 'group' | 'normal'`). The order, and its bill, get the
  price group (if chosen) and the agent. The agent field shows only while sales agents are on (Settings › Sales agents & commission).
- A price group or agent switched off later is left out; the link goes on at the normal prices.
- A signed-in customer with a price group of their own (§6a) gets the link's prices while those are chosen; **Normal price** is then
  their own price. Sign in shows on a link as on a table, and stays hidden while Phone number is Off.
- Orders are for **pickup**: name and phone are asked as set in Settings (§5; until 2027-01-02 always), 60 orders may wait (a table: 6), cash reads "Cash when you collect it".
- Every choice in Settings, the look, the design and sold-out items count on a link as on a table. Installed from a link, the app opens
  that link again, so its prices and ordering stay (a table's opens the menu without a table, §3a).
- Not built: home delivery with an address.

## 5. Settings (QR menu › Settings)

| Setting | Choices | Default |
|---|---|---|
| Taking orders | On / Off (Off = the menu can be read, not ordered from) | On |
| Name · Phone number | Off / Optional / Must fill, each | Optional |
| Order without choosing a payment (pay the staff later) | On / Off | On |
| Cash | On / Off; reads "Cash at the table" for a table, "Cash on delivery" where the order is delivered | On |
| Pay now with Razorpay | Off / On / Test keys; needs those Razorpay keys in Online payments | Off |
| Guest may cancel until accepted | On / Off | On |
| Ask for notifications after ordering | On / Off | On |
| Ask to receive offers (needs the one above) | On / Off | On |
| Offer to install on the first visit | On / Off | On |
| Opening hours | Always / the shop's hours | Always |

At least one way to order must stay on. With Razorpay the shop rings when the money is in; an unpaid order shows as
"Online · not paid" and doesn't ring, and is dropped after 30 minutes. Rejecting a paid order refunds it. **Test keys** are for
trying it: nobody is charged, so it doesn't count as a way to order, and the guest and the staff both see that it is a test.

## 6. The guest's steps

1. Scan, see the menu, add items, a note per item.
2. Cart: name and phone (as set), payment, **Place order**. The phone box starts with the code of the business's country (+91, +966) and
   checks the number as that country writes it (docs/06 §17). A visitor can type another country's number with its own +.
3. Order page: "Waiting for the shop to accept", then "Accepted, ready in about 20 minutes", "Ready", or "Not accepted"
   with a reason written for guests. It updates by itself while open and makes a sound.
4. After the order is placed (never before) a card asks to switch on notifications. The browser's own question comes
   only after the guest taps **Notify me**: a refusal there can't be asked again.
5. **Order more** adds another order for the same table. The staff can put a table's orders on one bill.

## 6a. Signing in (2027-01-01)

- **Sign in** in the menu's header asks for a name and a phone number: no password, no code. The customer with that number is found, or
  made at once. Placing an order with both filled in signs in too. Continue as guest stays possible.
- This browser remembers them: a cookie of the shop's own (`qm_me_<business>`, 400 days from the last sign-in or order), read by the
  server, so the page opens with their prices. The cart shows who is ordering, with **Not you?**. An app installed on an iPhone keeps its
  own memory, so they sign in there once more.
- Every Place order is a separate order, all on that customer.
- **Your account** (the first letter of their name, in the header): their last 50 orders, newest first, and Sign out.
- **The number is not checked.** So it opens nothing that was ordered elsewhere: the list shows only orders placed by this customer
  *from this browser* (`meta.online.deviceId`), and nothing stored about the customer goes to the phone.
- **Price group.** A customer with one (their own, else their customer group's) sees and pays its prices, marked "Special price for you"
  where lower than usual; the usual price isn't shown. The order keeps `price_group_id`, so the bill follows. Items without a group price
  keep the usual one. A guest who gives the number only in the cart also pays the group's price, never more than they were shown.
  As the number isn't checked, somebody who types a customer's number gets that customer's prices.
- Phone number set to **Off** in Settings hides Sign in.

## 7. The staff's side

- The existing alert, now with the **table in large letters**. It rings until Accept, Reject or Review on any device;
  "Silence for 1 minute" stays. Same on admin, normal POS, simple POS, and the desktop app.
- The alarm needs the app open on at least one device. For when it isn't, each phone or computer can switch on a message for new
  orders: Settings › Order alerts › This device. In a browser it needs the website in Chrome or Edge. In the
  **Android app** (versions after 0.2.140, on the **Online** connection) it goes through Firebase: docs/23 §New orders with the app closed.
- **Desktop with cloud sync**: a guest's order wakes the company's PCs (`notifyOutsideOrder`, `lib/live.ts`), which pull it and tell their own
  screens (`/api/sync/run` → `notifyScreens`): it reaches the PC in about a second and rings there, also on tablets using that PC, and with the
  window minimised. Then the app shows a system notification too (`window.desktop.orderAlert`; desktop versions after 0.2.138); accepting on the PC tells
  the guest through the same sync. **With the shop's internet down, or a PC-only (setup A) company**, guests can't
  reach the menu on the internet. The Accept screen says when the guest has not been told yet.

## 8. Notifications to guests

- **Web Push** (one VAPID key for the platform), sent by the website right after the order changes, one service worker limited to `/m/`.
- **iPhone limit (Apple's, not ours):** Safari allows push only after the guest adds the page to the Home Screen, which
  few will do for one meal (installing, §3a, is that step). On an iPhone the order page keeps updating and sounds while open, and the card explains
  the Home Screen step. Where the business has WhatsApp on and a phone number was given, "accepted" and "ready" could
  also go by WhatsApp (not built). **Android Chrome works fully.**
- Order messages: accepted, ready, not accepted, refunded. A push shows no prices or names on a locked screen.
- **Offers need their own yes.** A separate, unticked "Also send me offers" box. Its date and wording are kept. Every
  offer has "Stop offers", and a stopped or expired device is never sent to again.
- **Offers screen**: title, text, picture; it opens the menu. To everyone who agreed, those who ordered in the last N days,
  or not for N days; now or at a time. Shows sent, opened, not sent. At most one offer per device a day.
- **Guests screen**: name, phone, device ("Android · Chrome"), last order, orders, spent, notifications, offers. Deleting a guest
  deletes the device and the subscription.

## 9. Stopping misuse

- 3 orders waiting per phone, 6 per table; a daily limit for the shop. **No limit by internet address**: every guest on
  the shop's Wi-Fi shares one.
- An idempotency key per cart, so a double tap makes one order.
- Order pages open only with the order's own unguessable token. The blocked-numbers list of the Online store applies.
- Public reads and writes are rate limited; push addresses are checked against known push services before we call them.

## 10. Data (business database, `business_id` on every table)

```
qr_menu_items        product_id, is_visible, title, description, image_key, sort_order, is_popular, sold_out_on,
                     hidden_variation_ids, sold_out_variations [{id, on}]
qr_menu_slides       kind 'slide' | 'banner', image_key, title, link_type, link_ref, starts_on, ends_on, is_active, sort_order
qr_menu_designs      name, version, source, clean jsonb, is_live, created_by (last 10 kept)
qr_menu_categories   category_id, is_visible, title, sort_order
tables_ (+)          kind 'table' | 'area' | 'link', qr_token unique, qr_enabled, sort_order, price_group_id?, agent_id? (links)
guest_devices        device_key (made by the phone), contact_id?, name, phone, platform, browser, last_order_at,
                     offers_at?, offers_text, offers_stopped_at?, last_offer_at?
push_subscriptions   guest_device_id | user_id, endpoint unique per business, p256dh, auth, orders, repairs (what a staff device hears)
order_pushes         document_id, what ('guest:accepted', 'staff:<subscription>'): each message once; kept 3 days
push_campaigns       title, body, image_key, audience jsonb, send_at, status, sent, failed, held, opened
offer_sends          campaign_id, guest_device_id?, key, result, opened_at: each phone once per offer; kept 60 days
documents (use)      table_id, meta.online.{channel: 'qr', deviceId}
businesses.settings.qrMenu   §3 sections, category bar, look and colours; §5 settings
```

`guest_devices`, `push_subscriptions`, `order_pushes`, `push_campaigns` and `offer_sends` never sync to PCs (`LOCAL_TABLES`); the rest does.

Permissions: `qr_menu.view`, `qr_menu.arrange`, `qr_menu.design`, `qr_menu.tables`, `qr_menu.settings`, `qr_menu.guests`,
`qr_menu.offers`. Payments keep `ecommerce.payments` / `ecommerce.refund`, which must also open for this module.

## 11. Phases

| Phase | What | Done when |
|---|---|---|
| **Q1** | Module, tables and codes, Show on public menu, Arrange menu, slider and banner, guest menu page (read only), install, printing codes | A printed code opens the arranged menu on a phone, and it installs on Android and iPhone |
| **Q1b** | Design: colours, paste a design, guide for AI, versions | The guide's example, and one made by ChatGPT, show correctly; a design with scripts comes out clean |
| **Q2** | Ordering, name / phone settings, cash and pay later, alarm with the table, accept, live order page | Order on a phone rings on POS, simple POS, admin and desktop; Accept shows on the phone |
| **Q3** | Razorpay | Paid with Razorpay's test keys, rings once paid, reject refunds |
| **Q4** | Push to guests, Guests screen, push to staff phones | "Accepted" arrives on a locked Android phone |
| **Q5** | Offers | Sent only to guests who agreed; stop works |

## 12. To decide

1. **Table bills:** one bill for all of a table's orders at the end (proposed), or a bill per order? Today it is a bill per
   order when no phone number was given: a walk-in bill must be paid in full, and `sale-merge` refuses walk-in bills.
2. **Delivery** from a QR code (a code on a leaflet, with an address)? "Cash on delivery" was asked for. Proposed: tables
   and areas first, and an area may be switched to "deliver to an address" using the Online store's delivery charge.

## 13. What is built (Q1 to Q5)

| Part | Where |
|---|---|
| Rules shared by staff preview and guest page; `guestMenu()` is the only place that decides what a guest is given | `src/lib/qr-menu/rules.ts` |
| Cleaning a pasted design: HTML to a tree of allowed tags drawn by React, CSS read into rules and written out again | `src/lib/qr-menu/design.ts`, `components/qr-menu/DesignNodes.tsx` |
| The guide the owner copies (docs/42 word for word; a test compares them) | `src/lib/qr-menu/guide.ts` |
| Reads and writes | `src/lib/services/qr-menu.ts`; the guest's side `qr-menu-public.ts` |
| Staff screens: Arrange menu, Menu design, Tables & codes, QR menu settings (website only) | `src/app/(app)/qr-menu`, `src/components/qr-menu` |
| "Show on the public menu" on the product form, and for ticked products on Products (needs `qr_menu.arrange`) | `ProductForm.tsx`, `ProductTable.tsx` |
| Guest page `/m/<token>`, its manifest and icon, the service worker | `src/app/(guest)/m`, `public/m/sw.js` |
| Its content policy (a new nonce each time, no script but the page's own) | `src/proxy.ts` |
| Table cards, six on an A4 page | `/qr-menu/codes` |
| Ordering rules: settings, limits, what a phone may send, the order's stages for the guest | `src/lib/qr-menu/order.ts` |
| Placing, reading and cancelling an order; its routes `/m/<token>/order` and `/order/<id>` | `src/lib/services/qr-order.ts`, `src/app/(guest)/m/[token]/order` |
| Paying: starting, checking, paying the staff instead, dropping unpaid orders (`qr_unpaid` job) | `services/qr-order.ts`, on the store's `lib/store/pay.ts` and `services/online-pay.ts` |
| Signing in, earlier orders; its route `/m/<token>/me`, and the cookie | `src/lib/services/qr-guest.ts`, `src/lib/qr-menu/me.ts`, `components/qr-menu/GuestAccount.tsx` |
| Price group prices for a signed-in guest | `groupPricesOf` (`services/qr-menu.ts`), `withGroupPrices` (`rules.ts`), `matchLines` (`order.ts`) |
| Razorpay's payment window on the guest's phone | `src/components/qr-menu/checkout.ts` |
| Cart, order page, and following the order (every 4 seconds while it waits, then 15) | `useCart.ts`, `GuestOrder.tsx`, `useOrders.ts` in `src/components/qr-menu` |
| The table in the alarm, orders board, order page, POS orders and kitchen screen | `OrderAlerts.tsx`, `services/order-flow.ts`, `services/sales-orders.ts`, `services/kitchen.ts` |
| Messages: the platform's key, who gets them, what each still has to be told, the Guests list | `src/lib/services/push.ts`; the words `src/lib/qr-menu/push.ts` |
| Encrypting and signing a Web Push message, the known push services | `src/lib/web-push.ts` (Node's own crypto, no library) |
| Notify me on the order page; its route `/m/<token>/push` | `usePush.ts`, `GuestOrder.tsx`, `src/lib/browser-push.ts`; shown by `public/m/sw.js` |
| New orders with the app closed, for staff | `components/settings/StaffPush.tsx`, `public/push/sw.js`, `src/lib/push-here.ts` (signing out ends it) |
| Offers: who gets one, sending, opened and stopped; its route `/m/<token>/offer` | `src/lib/services/offers.ts` (`offer_send` job); the words `src/lib/qr-menu/offers.ts` |
| Offers screen | `/qr-menu/offers`, `components/qr-menu/Offers.tsx`; permission `qr_menu.offers` |
| Guests screen | `/qr-menu/guests`, `GuestsTable.tsx`; permission `qr_menu.guests` |

- A token is `<business>-<26 letters>`: a table's (`tables_.qr_token`) or the menu's own (`settings.qrMenu.shopToken`,
  what an installed menu opens). A new code or a deleted table stops the old one at once.
- An installed menu shows the table scanned in the last 4 hours on that phone; the install offer stays away 30 days
  after it is closed. No menu is kept for use without internet: the price must be today's.
- "Sold out today" is a date in the business's time zone, so it ends by itself.
- A design is refused if it hides the name, price, table, category bar or button (on the server by its rules, then in the
  preview by measuring the page at a small phone's width).
- **Ordering.** The server prices from `guestMenu()`: an item that is hidden, sold out or at another price than the guest saw is
  refused and the menu reloads. One key per cart as it stands makes a retry the same order. Stock isn't checked: "Sold out
  today" is the switch for that.
- A name without a phone number stays on the order (`meta.online.name`), shown in place of "Walk-in customer". A number
  finds or makes the customer; an existing one is never changed, and nothing about them goes back to the phone but their price group's prices (§6a).
- A rejected order shows its reason to the guest only when it is one from Settings › Accepting orders, unchanged. A reason typed by
  staff, or a note added to one, isn't shown.
- QR orders ring outside the Online store's hours too, whatever "Only in shop hours" says. The QR menu's own "Only in opening
  hours" is offered when the Online store module is on, as the hours are set there.
- Bill it, on computers, asks how a walk-in guest paid, as phones already did.
- **Paying online.** Uses the business's one Razorpay account (docs/27 §7d); the webhook, refunds and books are the same. The
  store's own switches (Pay online at checkout, Only online payment) don't touch the QR menu.
- An unpaid order can be paid again, paid to the staff instead (it rings then), or cancelled. Pay again first asks Razorpay about
  the last try, so nobody pays twice; if Razorpay can't be reached it refuses for the moment.
- The 30 minutes are checked by the 5-minute job, which asks Razorpay before dropping and waits while the guest has just opened the
  payment window. Money that arrives after the order was dropped or billed goes back by itself. Staff may accept an unpaid order.
  The job ends as soon as the order is paid, cancelled or paid to the staff, so it doesn't hold up other shops' jobs.
- A walk-in's money is never kept as an advance: it would sit on the shared "Walk-in customer". What no order or bill took goes back,
  whatever **When the bill is less** says.
- Razorpay's window needs their site allowed in the page's content policy (`frame-src`, `connect-src`, `form-action`), and the page
  sends only the website's name as referrer, never the table's address.
- A shop PC has no Razorpay records, so it refuses to reject a paid online order and says to do it on the website.
- `ecommerce.payments` and `ecommerce.refund` open with either module; the Online payments screen then leaves out the store's switches.
- **Messages.** `tellOrders(business)` looks at the recent orders and tells what hasn't been told, so anything may call it at any time:
  every order change (`notifyLocation`), a shop PC's upload (`syncPush`) and the 5-minute job, which catches what was missed. A
  message that fails is tried twice, then again by the next look; a browser that is gone is forgotten.
- A guest hears accepted, ready, not accepted, cancelled and "your money is on its way back", each once, and only within half an hour
  of the change: a PC that was offline doesn't bring old news. Their own cancelling, and what was on the screen when they tapped
  Notify me, are no news.
- On a PC working straight on the shared database (setup D) the message leaves with the 5-minute job.
- Staff get one message per order, following Order alerts: the same roles, their locations, and the owner after the set minutes. Only
  orders from the menu or online store, not the ones staff take. It makes the phone's normal short sound; the long ring needs the app open.
- The platform's key is made by itself the first time and kept sealed in `platform_settings` (`web_push.keys`). It needs
  `DB_CRED_KEY`; without it messages aren't offered. **Losing it means every phone has to switch messages on again.**
- iPhone: a guest's installed menu keeps its own memory, so messages come for orders placed from there. For staff, iPhones aren't
  supported: the staff website has no install file.
- **Offers.** A guest agrees by ticking "Also send me offers" beside Notify me, or later on the order page; the box is never ticked for
  them. They stop with **Stop offers** on the message (Chrome and Edge; not on iPhone or Firefox), at the foot of the menu, or on
  the order page. **Stop messages** stops offers too, and switching messages on again is not a new yes.
- An offer starts at once, and a job finishes what a restart cuts off. One set for later starts with the 5-minute job; more than 6 hours
  late it isn't sent ("today, 12 to 4" is no use tomorrow). It can be cancelled until it starts.
- One offer a day is by the shop's calendar day. "Not sent" counts phones that couldn't be reached and those that had one that day.
- "Opened" counts taps on the message, once a phone. A guest who only reads it on the lock screen isn't counted.
- "Billed" on the Guests screen counts that phone's billed orders, without tests. Deleting a guest keeps the orders and the customer.
- Tried with a real Chrome and Google's push service on a local copy: new order to staff, accepted to the guest. Not checked yet: a
  locked Android phone, an iPhone, Firefox and Edge.
- Not built: messages to an Android app connected to a shop PC (the website doesn't know those tablets),
  "the guest has not been told yet" on a PC's Accept screen, and WhatsApp as a second way.
- Not checked yet: a payment with a shop's own Razorpay test keys (tried with a stand-in for Razorpay; their real window does load).
- Not checked yet: a design made by ChatGPT itself, and installing and ordering on a real iPhone and Android phone.
- Tests: `tests/qr-menu-design.test.ts`, `tests/qr-menu-services.test.ts`, `tests/qr-menu-orders.test.ts`, `tests/qr-menu-pay.test.ts`, `tests/qr-menu-push.test.ts`, `tests/qr-menu-offers.test.ts`.
