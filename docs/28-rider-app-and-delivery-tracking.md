# 28 — Rider app, delivery runs, route planning and live tracking (plan)

Goal: a delivery boy (rider) gets the orders assigned to him on his phone, in the best order to drive them, marks each
one delivered (with proof and the cash he collected), and while he is out the shop and the customer can see where he
is. It serves every delivery order — online (docs/27), POS, phone, WhatsApp — not only the online store.

We ship the **Rider API** (`/api/rider/v1`), its OpenAPI file and a developer guide, the same way as the Store API
(docs/27 §5a). The rider app is a **Flutter Android app in its own repo** (decided 2026-11-21, §14.4).

Status: **planned 2026-11-21, nothing built.** Phases R1–R3 in §13; R1 starts after the online store's orders (docs/27
E4). Decisions in §14. Screens get a mock-up before any code.

## 1. What already exists (checked in the code)

- **Orders carry the delivery** (`documents`): `order_type`, `delivery_address` (jsonb with `lat` / `lng`, phone,
  landmark), `delivery_zone_id`, `delivery_charge`, `delivery_status` (today only empty / `delivered`),
  `delivery_person_id`, `delivered_at`, `delivery_note`, `promised_at`. "Mark delivered" exists (`sales-orders.ts`).
- **Customer addresses** (`contact_addresses`) have `latitude` / `longitude`.
- **Delivery zones** (`delivery_zones`): per shop, charge, free above, minimum order, max distance (km), PIN codes, a
  map polygon, ETA minutes.
- **Permissions** `delivery.assign_rider`, `update_status`, `view_own`, `view_all`, `zones.manage`, `collect_cod`,
  `cancel_in_transit` are registered (module `delivery`), but no screen uses them yet.
- **Maps and routing from Lanes** (docs/modules/lanes-field-sales.md): `components/lanes/LaneMap.tsx` (Leaflet,
  OpenStreetMap tiles, numbered pins, road route drawn over a dashed hint), `lib/osrm.ts` (`fetchRoadRoute`,
  `optimiseOrder` = OSRM trip, ≤ 25 stops, public demo server unless `NEXT_PUBLIC_OSRM_URL`), `lib/geo.ts`
  (haversine, `myPosition`, `openMapsLeg` = Google Maps a leg at a time from the driver's position), drag-to-reorder
  (`lib/use-drag-order.tsx`), trips with stops, skip reasons and an end-of-round hand-over.
- **Live pings**: `lib/live.ts` (`notifyLocation`, Supabase Realtime topic per shop) — the orders board already
  refreshes on it.
- **Delivery options** (docs/27 §7a, planned): Express / Slots / Courier / Pickup; a slot is the natural unit of a run.

## 2. Who is a rider

- A normal staff **user** with a role "Rider" (seeded: `delivery.view_own`, `delivery.update_status`,
  `delivery.collect_cod`), linked to a shop (`user_locations`). Rider profile on the user: vehicle (bike / scooter /
  van / cycle), capacity (orders or kg per run), phone, active / off duty.
- **App sign-in**: phone + **WhatsApp OTP** (the docs/27 §6a sender), or username + PIN for shops without WhatsApp.
  The app gets a **device token** (`bo_rt_…`, SHA-256 in the control database like store keys / AI tokens) bound to
  that user and phone: revocable from the portal ("Lost phone"), expires after 30 days unused. The token resolves the
  business and runs inside its database (`withBusiness`), with the user's own permissions — never more.
- **On duty / off duty** switch in the app. Off duty: no assignments, **no location sent**.

## 3. Delivery runs

A **run** is one rider's trip from the shop: several orders in a planned order of stops, then back.

**Tables** (business database, synced like orders, so a hybrid PC can assign):
- `delivery_runs`: shop, rider, slot (date + slot id, optional), status `planned → out → done | cancelled`,
  planned distance / time, actual distance, started / ended at, cash expected / handed over, notes.
- `delivery_run_stops`: run, order (document), position, planned ETA, status, arrived / done at, failed reason,
  proof (code checked / photo attachment), COD collected (amount, method).

**Assigning** (portal, `delivery.assign_rider`):
- One order → a rider (makes or extends his open run).
- **A slot at once**: "Morning slot, Kakkanad" → pick riders → the planner splits the orders between them (§5).
- **Express**: suggested to the nearest free rider, or added to a run already heading that way if it still meets its
  promised time; otherwise a run of one.
- **Suggestions, never silent**: nearest free rider (by live position, else by shop), capacity left, on-time risk.
  Staff confirm; the rider's app rings.
- Re-assign / remove a stop before pickup; after pickup only with `delivery.cancel_in_transit`.

## 4. Where the customer is

- **From the order**: the shop front (Store API) sends `lat` / `lng` with the address — the phone's GPS or a pin the
  customer drops. Saved on the order and on the customer's address, so the next order already has it.
- **From the portal**: staff drop or move the pin on the order or the customer's address. A typed address can be
  **looked up** (geocoded) on OpenStreetMap data, and staff confirm the pin — a lookup is never trusted on its own.
- **No pin, no run**: an order without a pin shows "No pin" on the deliveries board and in the planner; it can still
  be assigned, but the planner puts it last and the rider sees "call the customer".
- Zone check: a pin outside every delivery zone (polygon / max distance) is flagged before the order is confirmed.

## 5. Route planning

- **Engine: VROOM on top of OSRM, self-hosted on our VPS** (decision §14.1). VROOM solves the vehicle-routing
  problem with:
  - start (and end) at the shop,
  - each stop's **time window** — Express `promised_at`, the slot's end, a customer's "after 5 pm",
  - **capacity** per rider (orders or kg),
  - several riders at once (splitting a slot between them),
  - service time per stop (default 3 min).
  It returns, per rider, the stop order, distance, duration and an ETA per stop. OSRM gives the road geometry for the
  map (the `/route` call `lib/osrm.ts` already makes).
- **Map data**: an OpenStreetMap extract of the area we serve (Kerala, or South India later), refreshed monthly by
  the VPS cron. It runs in its own systemd slice next to the app; check room first with
  `deploy/vps/check-capacity.sh` (the billing slice is capped at 4 GB).
- **Fallback**: if the planner is down, the run keeps the order staff gave it and the map shows the dashed hint with a
  badge, like Lanes — a straight line is never passed off as the route.
- **People stay in charge**: the plan is a suggestion; staff drag stops (`use-drag-order`) and press **Re-plan**. The
  rider can't reorder (it would break the customers' ETAs) but can mark a stop "skip for now" with a reason.
- **Re-plan while out**: a failed stop or a new Express order re-plans the rest of the run from the rider's position.

## 6. Rider API (`/api/rider/v1`)

Bearer device token; every call scoped to the rider's business and his own runs. JSON, stable error codes, rate
limits, OpenAPI file — the Store API's conventions (`lib/store/api.ts`).

| Endpoint | What |
|---|---|
| `POST /auth/otp`, `POST /auth/verify` | phone → WhatsApp code → device token |
| `GET /me`, `POST /duty` | profile, shop, on / off duty |
| `GET /runs?date=` | today's runs (planned / out / done) with totals |
| `GET /runs/{id}` | stops in order: customer name, phone (call button), address, pin, items to hand over, amount to collect, notes, ETA; the route geometry |
| `POST /runs/{id}/start` | picked up everything, leaving the shop (orders → *out for delivery*, customers told) |
| `POST /stops/{id}/arrived` | at the door |
| `POST /stops/{id}/delivered` | with the customer's 4-digit code **or** a photo, and COD collected (amount, cash / UPI) |
| `POST /stops/{id}/failed` | reason (not home, wrong address, refused, closed, other) + note / photo; the order goes back to the shop |
| `POST /runs/{id}/end` | back at the shop: cash to hand over, returned items |
| `POST /location` | batch of GPS points (lat, lng, accuracy, speed, time) while on duty and a run is out (§9) |
| `GET /history?from=&to=` | his past runs, deliveries, cash handed over (and delivery pay, if used) |

Every write is idempotent (`Idempotency-Key`), so a retry on a weak network never marks a stop twice.

## 7. The rider app (for its developer)

Today's runs → a run: the map with the route and numbered pins, the stop list under it, the next stop on top with
**Call**, **Navigate** (opens Google Maps / the phone's map app from where he is, like `openMapsLeg`), **Arrived**,
**Delivered**, **Failed**. Delivered asks for the customer's code (or a photo) and the cash. End run shows the cash to
hand over. Works offline for status taps: queued and sent in order when the network is back (Idempotency-Key).

## 8. Statuses, proof and cash

- **Order `delivery_status`** grows from empty / `delivered` to: `assigned → out_for_delivery → arrived →
  delivered | failed` (failed → back at the shop → re-assign or cancel). The orders board, the customer's order status
  (Store API) and WhatsApp messages read it.
- **Proof of delivery**: a 4-digit **delivery code** per order, sent to the customer on WhatsApp and shown in their app;
  the rider types it. Without it (old phone, no WhatsApp): a photo at the door (attachment kind `delivery_proof`).
  Setting: code required / photo allowed / either.
- **COD**: what was collected per stop (cash / UPI) is recorded as the order's payment by the rider
  (`delivery.collect_cod`) — the normal payment path, so the bill shows paid. **End of run**: cash expected vs handed
  over; a difference is logged on the run and the rider, and shows in the run report.
- **Delivery pay** (optional): per delivery or per km through the commissions module (docs/modules/commissions.md).

## 9. Live location

- **When**: only while the rider is **on duty and a run is out**. Never off duty, never between runs. The app says so
  on screen.
- **How often**: every 10–15 s while moving, every 60 s while stopped (battery). Sent in batches to `POST /location`.
- **Stored**: `rider_positions` — the latest point per rider (one row, updated) — and `rider_position_points` — the
  trail, deleted after **7 days** by a light job. Both stay in the cloud database and are **not synced to PCs**
  (`LOCAL_TABLES`): too many rows, and a PC map reads the cloud anyway.
- **Admin map** (`delivery.view_all`): every rider's dot (colour = on time / late), his route and stops coloured by
  status, last seen. Pushed live through a Realtime topic per shop (`lib/live.ts` gets a `riders` kind).
- **Customer tracking**: while *their* order is out for delivery, the rider's position and "arriving in ~8 min" (OSRM
  ETA from his position). In their app via the Store API (`GET /orders/{id}/track`, the signed-in customer only) and
  for POS / phone / WhatsApp orders through a **tracking link** `/d/[token]` (public, no sign-in, like `/s/[token]`;
  works until delivered + 30 min, then shows "Delivered"). The customer page polls every 10 s; no rider name or phone
  beyond what the shop chooses to show, and no trail.
- **"You're next"**: when the rider leaves the stop before, the customer gets WhatsApp with the tracking link.
- **Late alert**: when a stop's ETA passes its promised time, the board and the admin map flag it.

## 10. Portal screens (mock-up first)

- **Deliveries** (`/deliveries`): today's board by slot / Express — unassigned, assigned, out, delivered, failed;
  "No pin" warnings; assign one or many; Pause Express (docs/27 §7a).
- **Plan a slot**: pick the slot and riders → planned runs on the map, per-rider distance / time / load → drag to
  adjust → Send to riders.
- **Live map**: riders, runs, stops, late ones.
- **Run page**: stops, times, proof, cash expected / handed over, actual vs planned route.
- **Riders**: profiles, vehicle and capacity, devices (revoke), on duty now.
- **Reports**: on-time %, failed deliveries by reason, km per delivery, COD differences, per rider and per area.

## 11. Runtime and sync notes

- The Rider API runs on the Worker like the Store API; the planner calls go to OSRM / VROOM on the VPS over HTTPS
  with a shared secret (never exposed to the app or the browser).
- Runs and stops sync to hybrid PCs (~3 s up / ~1 s down, docs/27 §1), so a shop PC can assign and see statuses;
  positions don't sync. A shop whose PC is offline still delivers: the rider's app talks to the cloud.
- Setup A (offline hub only) has no rider app — nothing on the internet can reach it.
- Positions are the busiest write (20 riders × 6 a minute × 10 h ≈ 72 k rows a day): batched inserts, a latest-row
  upsert, the 7-day purge, and an index on (rider, time).

## 12. Security and privacy

- Device tokens hashed, per phone, revocable, and refused under "Log in as". Every call checks the rider owns the run
  / stop.
- Customer phone numbers and addresses reach the rider only for **his** stops, and only until the run ends + 1 day.
- Location is sent only on duty during a run; the trail is kept 7 days. The customer sees the rider only while their
  own order is out.
- Coordinates go only to **our** planner (self-hosted), not to a third-party routing service.

## 13. Phases

| Phase | What | Done when |
|---|---|---|
| **R1** | Rider role and profile, OTP sign-in + device tokens, assign orders to a rider (one or many), runs and stops tables, Rider API: runs, start, arrived, delivered (code / photo), failed, end with cash; Deliveries board; statuses on the orders board and the customer's order status | a rider marks three orders delivered from the app, collects COD, and the shop sees it on a hybrid PC |
| **R2** | Customer pins (from the order, dropped in the portal, looked up), zone check, OSRM + VROOM on the VPS, Plan a slot (several riders), Re-plan, maps in the portal and the run's route in the API, ETAs per stop | a morning slot of 20 orders is split between two riders on a sensible road route with ETAs |
| **R3** | Live location (batches, latest + 7-day trail), admin live map, customer tracking (Store API + `/d/[token]` link), "You're next" and out-for-delivery WhatsApp, late alerts, reports, delivery pay | a customer watches the rider approach and gets "You're next" |

Tests: a rider can't read or touch another rider's stops or another business; idempotent status taps; the slot
planner keeps time windows and capacity; positions refused off duty; tracking link stops after delivery; purge job.

## 14. Decisions

1. ~~**Route planner**~~ — **decided 2026-11-21: self-hosted OSRM + VROOM on our VPS** (customer locations stay with
   us, no per-call cost). Open: Kerala only or South India; check VPS memory first.
2. **Map tiles** — OpenStreetMap's own tile servers don't allow heavy app use (Lanes uses them today). Proposed: a
   tile provider with a free tier (MapTiler / Stadia) behind one setting (`NEXT_PUBLIC_MAP_TILES_URL`) for Lanes and
   deliveries, self-hosted tiles later.
3. **Address lookup (geocoding)** — the public Nominatim service (1 lookup a second, staff-confirmed, cached) to start,
   or self-hosted with the planner.
4. ~~**Rider app**~~ — **decided 2026-11-21: a Flutter Android app in its own repo** (the user will give the repo),
   built against the Rider API only, like the shop front (docs/27 §5b). iPhone later from the same Flutter code.
5. **Proof of delivery default** — code required, or code / photo either.
6. **Delivery pay** — none in v1, per delivery, or per km.
