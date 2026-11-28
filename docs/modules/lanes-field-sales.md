# Module — Lanes (Van Sales, Delivery & Field Collection Routes)

Idea taken from Quikpair frontend (`src/pages/lanes`) and backend (`LaneController`, `LaneReportService`, migrations `lanes`, `lane_customer`, `lane_user`, `sales.lane_id/sale_latitude/sale_longitude`, `company_message_templates`). For businesses that go to the customer: van sales, route delivery, weekly collection rounds, distributor beats.

## Concepts
| Term | Meaning |
|---|---|
| **Lane** | A named route: code (`A-01`), name ("Lane A — North Market"), description, status (active/inactive), location it belongs to, assigned reps (users), visit schedule (days of week / every N days), default price group (optional — wholesale beat vs retail beat). |
| **Stop** | A customer on the lane with a sequence number, optional geo-point (lat/lng from the customer's address), expected visit window, notes ("collect Tuesdays only"). A customer can be on several lanes. |
| **Trip** | One execution of a lane by a rep on a date: started/ended time, vehicle (optional), opening stock loaded on the van (optional, v1.5), stops visited with outcome. |
| **Stop visit** | What happened at a stop during a trip: visited / skipped (+ reason: closed, no cash, not needed), sales made, payments collected, notes, GPS + time stamp. |
| **Default lane** | Per user; new sales/payments by a rep default to their lane (Quikpair `/lanes/default`). |

## Features
1. **Lane management** — CRUD, assign reps, reorder stops by drag or **auto-optimise** (nearest-neighbour from the location, or a routing API later), copy a lane, bulk-add customers by area/pin code/customer group.
2. **Trip execution (rep, mobile browser)** — start trip on a lane → ordered stop list with distance from current position, "nearby customers not on this lane" (radius search on customer geo-points), open the whole route in Google Maps; at a stop: **Collect payment** (pay contact due → allocations), **New sale** (invoice or POS-style, price group from lane/customer), **Add note / photo**, **Skip with reason**; mark visited; end trip with summary (sales, collected by method, stops visited/skipped, km if GPS).
3. **Sales & payments carry `lane_id` and `trip_id`** so every rupee is attributable to a route and a rep.
4. **Collection targets** (optional): expected collection per stop = customer's due; trip shows target vs collected.
5. **Van stock** (v1.5): load stock onto a "van location" (stock transfer) at trip start; sales during the trip deduct from the van location; unload at end. Uses the existing multi-location stock — no new stock logic.
6. **Reports**
   - Lanes report: by lane / rep / date range → sales, collected, split by payment method / account, stops visited vs planned, skipped reasons.
   - Customer visit history: last visited, last collection, days since visit (feeds "not visited in 30 days" list).
   - Rep day sheet: printable/WhatsApp summary at trip end (cash to hand over).
7. **Permissions** — keys are `lanes.*`, **not** `lane.*`/`trip.*`: the module gate keys off the first segment (`can()` in `auth/session.ts`) and the optional module is registered as `lanes`, so anything under another prefix would be silently switched off. Built: `lanes.view`, `lanes.view_assigned_only`, `lanes.create`, `lanes.edit`, `lanes.delete`, `lanes.assign_reps`, `lanes.set_stop_location`, `lanes.reports.own`, `lanes.reports.all`, `lanes.dashboard_widget`, `lanes.trip.start`, `lanes.trip.end`, `lanes.trip.view_own`, `lanes.trip.view_all`, `lanes.trip.cancel`.
   `view_assigned_only` is a **restriction**, not a capability, so the Manager default role explicitly does *not* get it — a blanket grant leaves a supervisor with an empty lanes list (Quikpair had to undo exactly that in `2026_09_02_120000_revoke_blanket_lane_restriction_from_admin_roles`).
8. **Nearby customers**: Haversine distance on `contact_addresses.latitude/longitude`, default radius 150 m, limit 10, any customer with a saved location regardless of lane — done in SQL (or PostGIS `earthdistance` extension on Supabase).

## Reporting rules (learned from Quikpair's `LaneReportService` — they got these wrong first and documented the fix)
1. **A lane is its customers, not its sales.** The lane report is scoped by the customers on the lane (`lane_stops`), *not* by `documents.lane_id`. Whatever those shops bought and paid belongs to the round, even if the invoice was raised from the normal sales page. A customer on two lanes is counted under both, by design. (`lane_id`/`trip_id` on documents are still stored — they answer "what was done *during this trip*", a different question.)
2. **Two date axes, two people.** A **sale** belongs to the user who raised it, dated by `doc_date`. A **collection** belongs to the user who took the money (`payments.created_by`), dated by `paid_at` — often a later day and a different rep than the sale. Never attribute collections through the invoice.
3. **Collections count every payment from the lane's customers** — against sales, opening balance, or anything else — because "pay contact due" allocates oldest-first without knowing about lanes.
4. Report output shape: `summary {sales_count, sales_total, collected, writeoff (returns/credit notes), pending}`, `by_lane`, `by_user (rep)`, `by_customer`, `by_day`, `by_lane_user`, `by_account (payment account / method)`, plus an itemised collections list (capped, e.g. 500 rows).
5. Report window defaults to **one day** (today); an open-ended default would sum every round ever.
6. Visibility: `lane.reports.all` sees every lane; `lane.reports.own` sees only lanes the user is assigned to; `lane.view_assigned_only` restricts the lane list itself (admins exempt).

## Data model
```sql
create table lanes (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),
  code text, name text not null, description text,
  status text not null default 'active',
  color text,                                       -- map pin / badge colour
  price_group_id bigint references price_groups(id),
  schedule jsonb,                                   -- {"days":[1,4]} or {"every_n_days":7}
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index lanes_code_uq on lanes (business_id, code) where deleted_at is null and code is not null;

create table lane_reps (
  lane_id bigint references lanes(id) on delete cascade,
  user_id bigint references users(id) on delete cascade,
  is_default boolean not null default false,        -- Quikpair lane_user.is_default
  primary key (lane_id, user_id)
);
create unique index lane_reps_default_uq on lane_reps (user_id) where is_default;

create table lane_stops (
  id bigint generated always as identity primary key,
  lane_id bigint not null references lanes(id) on delete cascade,
  contact_id bigint not null references contacts(id),
  sequence int not null,
  note text,
  unique (lane_id, contact_id)
);
alter table contact_addresses add column latitude numeric(9,6), add column longitude numeric(9,6);

create table trips (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  lane_id bigint not null references lanes(id),
  rep_user_id bigint not null references users(id),
  trip_date date not null,
  started_at timestamptz, ended_at timestamptz,
  status text not null default 'planned',           -- planned | in_progress | completed | cancelled
  van_location_id bigint references locations(id),  -- v1.5 van stock
  summary jsonb,                                    -- frozen totals at end: {sales, collected_by_method, visited, skipped}
  notes text,
  created_at timestamptz not null default now()
);
create index trips_lane_date_idx on trips (lane_id, trip_date desc);

create table trip_stops (
  id bigint generated always as identity primary key,
  trip_id bigint not null references trips(id) on delete cascade,
  contact_id bigint not null references contacts(id),
  sequence int not null,
  status text not null default 'pending',           -- pending | visited | skipped
  skip_reason text,
  arrived_at timestamptz, left_at timestamptz,
  latitude numeric(9,6), longitude numeric(9,6),
  note text, photo_url text,
  unique (trip_id, contact_id)
);

alter table documents add column lane_id bigint references lanes(id), add column trip_id bigint references trips(id),
                      add column geo_latitude numeric(10,7), add column geo_longitude numeric(10,7);   -- where the sale was made (Quikpair sale_latitude/longitude)
alter table payments  add column lane_id bigint references lanes(id), add column trip_id bigint references trips(id);
create index documents_trip_idx on documents (trip_id);
create index payments_trip_idx  on payments (trip_id);
```

## Services
`lanes.ts`: upsertLane, setStops(laneId, contactIds[]), optimiseStops(laneId, fromLatLng), nearbyCustomers(lat, lng, radiusKm, excludeLaneId), setDefaultLane(userId, laneId); `trips.ts`: startTrip(laneId, repId) (copies stops), markStop(tripStopId, visited|skipped, gps), endTrip(tripId) (freezes summary), tripReport(filters), laneReport(filters).

## Reference mapping (Quikpair)
`lanes` (name, code, description, color, status) → `lanes`; `lane_customer` (sort_order) → `lane_stops`; `lane_user` (is_default) → `lane_reps`; `POST /lanes/{id}/customers` sync → `setStops`; `/lanes/{id}/report` + `/reports/lanes` (`LaneReportService`) → `laneReport` with the rules above; `/lanes/nearby-customers` → `nearbyCustomers`; `sales.lane_id/sale_latitude/sale_longitude` → `documents.lane_id/geo_*`. New here: explicit **trips** and **stop visits** (Quikpair infers from sales/payments), skip reasons, van stock option, lane price group.

## What is built (2026-09-18) — v1: core + trip execution

**Schema** `src/lib/db/schema/lanes.ts`, migration `drizzle/0011_lanes.sql`: `lanes`, `lane_reps` (`is_default`, one per user), `lane_stops` (`sequence`), `trips`, `trip_stops`; `documents.lane_id/trip_id/geo_latitude/geo_longitude`; `payments.lane_id/trip_id`. `contact_addresses.latitude/longitude` already existed, so a stop's pin lives on the customer and is shared with every other screen — a lane does not own locations. A partial unique index (`trips_open_uq`) means one live trip per rep per lane: a second "Start" resumes the first rather than opening a rival run.

**Services**
- `lanes.ts` — `listLanes` (route due, stop/mapped counts, reps, the user's open trip), `getLane` (ordered stops + live due + last visit), `saveLane` (details + stops + reps in one transaction; every client id tenant-checked), `setStops` (reorder alone), `deleteLane` (refuses while a trip is running), `setDefaultLane`, `defaultLaneId`, `setStopLocation`, `nearbyCustomers` (Haversine in SQL), `findLaneCustomers`, `laneCollectOptions`, `laneFormOptions`.
- `trips.ts` — `startTrip` (copies the stops, so editing the lane tomorrow does not rewrite what was walked today), `markStop` (visited / skipped + reason + GPS), `collectAtStop`, `endTrip` (freezes the day sheet into `trips.summary`), `cancelTrip`, `getTrip`, `listTrips`, `openTripFor`.
- `lane-report.ts` — `laneReport` / `visibleReportLanes` / `laneReportUsers`, following §Reporting rules exactly: scoped by the lane's customers, sales by `documents.created_by` + `doc_date`, collections by `payments.created_by` + `paid_at`, every payment from a lane customer counted, window defaults to today and is bounded by *local* midnights in the business's time zone (the DB session runs in UTC; `doc_date`/`paid_at` are timestamptz).
- `settle-post.ts` (new) — `settleContactTx` was lifted out of `ledger.ts` so the counter's "Receive payment" and a round's `collectAtStop` share one copy of the oldest-first allocation rules; `ledger.ts` keeps only the action. The extraction also moves the posting out of a `"use server"` file, per docs/05.

**Screens** `/lanes` (KPIs, search, status filter, per-row start/resume), `/lanes/new`, `/lanes/[id]` (windowed sold/collected + all-time owed + where the money landed, map, stop list with drag-reorder, pin, Collect, Sale), `/lanes/[id]/edit` (`EditorLayout`: details, map, drag-ordered stops, "Optimise order", stop picker showing each shop's due, day-of-week or every-N-days schedule, reps), `/lanes/trips`, `/lanes/trips/[id]` (the rep's round: map, nearest-stop hint, Collect, Sale, skip with a reason, note, set pin, end round with the hand-over summary), `/reports/lanes` (Routes / Collections / Accounts / Customers / Reps / Daily). `RouteLauncher` opens Google Maps a leg at a time from the driver's live position and remembers how far the round got in `localStorage` (per person, per device).

**Map** (`components/lanes/LaneMap.tsx`, Quikpair `LaneMap.vue`): OpenStreetMap tiles via **Leaflet**, numbered pins in visit order, a dashed straight line as a hint, and the real road route drawn over it from OSRM (`lib/osrm.ts`) with the drive's distance and time. Full-screen and locate-me controls; clicking a pin highlights its row and hovering a row highlights its pin. Leaflet touches `window` at import, so it is imported dynamically inside the effect — it never enters the server bundle and the Worker never pays for it — and the pins are `divIcon`s, so there are no marker image assets to resolve. If OSRM cannot be reached the dashed line stays and a badge says so; a straight line is never passed off as the journey. Set `NEXT_PUBLIC_OSRM_URL` to a self-hosted OSRM — the public demo is rate-limited and best-effort.

**Ordering the round** (`lib/use-drag-order.tsx`): drag the grip to reorder, on both the lane page and the editor. Only the handle starts a drag, because the rows carry links and buttons; rows move as the pointer passes them, so the list always shows the order that will be saved; and the ↑/↓ buttons do the same thing for keyboard. On the lane page a reorder is a draft until "Save order" — the round is what the van drives, so it does not change under a rep mid-drag. **"Optimise order"** (3+ pinned stops) asks OSRM for the shortest drive, keeping the first stop as the start and leaving unpinned stops at the end; it is a suggestion the user reviews and saves, never applied silently.

**Sales carry the round**: a stop's "Sale" opens `/sales/new?contactId=…&laneId=…&tripId=…`; `laneStampFor` re-validates both against the session, `SaleForm` posts them as hidden fields, and `saveSaleTx` re-checks that the trip is this rep's and still running before stamping the document and its payments.

## What is built (2026-11-28) — v2: Quikpair parity, phone first

The rest of Quikpair's lane features, and the lane screens rebuilt for a phone (the round is worked from one).

- **Stops are cards** (`components/lanes/StopParts.tsx`, shared by `LaneStops` and `TripScreen`): the same row on a phone and a desk, with a credit-coloured left edge (Quikpair `creditUtilization`: over the limit red, ≥80 % strong blue, otherwise soft blue) and "N % of limit"; thumb-sized icon buttons for Collect / Sale / ⋯ on a phone, labelled from `sm` up. The ↑/↓ buttons reorder on touch (HTML5 drag does not fire there); the grip is desktop only.
- **⋯ More sheet** (Quikpair's More sheet, a bottom sheet on a phone): look at the shop on a map (`mapsViewUrl`), drive there (`mapsNavigateUrl`), call, a WhatsApp reminder of the due (through `WhatsAppSendModal`, honouring opt-out), statement, their sales — plus Mark visited / Skip / Note / Pin on a trip.
- **Map pin picker** (`components/lanes/LocationPicker.tsx`): tap or drag the pin on a Leaflet map, "Use where I am", search a place (Nominatim, one request per search — never autocomplete), or paste a Google/OSM link or a lat,lng pair (`parseLatLng`; `maps.app.goo.gl` short links are refused with a hint, they need a redirect to resolve). Used from a stop, the lane editor's Map column (saved straight onto the customer) and the **customer form** (`LocationField`).
- **The pin survives a customer save** (bug fixed): `saveAddresses` (moved to `services/contact-addresses.ts`, out of the `"use server"` file) re-wrote the address rows without their coordinates, so editing a customer wiped the rep's pin. Now absent = keep, null = clear, half a pair = error; a pin with no street address gets a bare billing row. `tests/contact-pin.test.ts`.
- **Nearest stop**: "◎ Show nearby" ranks distance from the rep's position, scrolls to and flashes the nearest stop once, and a banner offers Collect / Sale there. `?focus=<contactId>` deep-links to a stop.
- **Route launcher** adds "Head to one shop": nearest to me, the next stop, or pick one — a single-destination Google Maps link, which also moves "reached up to".
- **Bill from a stop comes back to the round** with "✓ Bill … saved — Open to print or share", and the bill marks that trip stop visited (`sale-post.ts`; a skipped or visited stop keeps its status; the bill's GPS fills the visit's only if empty). Sale forms on a lane capture the rep's position (`geo_latitude/longitude`) when location is already allowed.
- **Trip map uses the shop's pin**, not the GPS spot where the stop was ticked off (bug fixed in `getTrip`). Staff-entered pins (`source='staff'`) win over others everywhere.
- **Dashboard "My rounds" widget** (`lanes.dashboard_widget`, `components/dashboard/widgets/LaneWidget.tsx`): the default lane's collected today and owed, the nearest shop on it (500 m), and the active lanes.
- **Phone layout**: lanes list as cards, the lane page's range strip scrolls (today / yesterday / 7 / 30 days), 2-column stats, a sticky End-round bar above the bottom tabs, `RecordHeader` keeps its title on narrow screens, and the map's overlays sit under sheets (`isolate`).

Verified 2026-11-28 on a local database at 375 px and desktop width: pin pasted from a Google link and saved, customer edited with the pin kept, a bill from a stop returning to the round and ticking the stop, the route sheet, the widget, the editor's pin sheet.

### Not built yet
Van stock (spec §5 — load onto a van location at trip start, unload at end), photos on a stop visit, collection targets per stop, bulk-add customers by area/pin code/group, CSV export of the report, a "near me" button in the sale form's customer picker and a "Nearby" filter on the customers list (both in Quikpair). The lane's `price_group_id` and `schedule` are stored and editable but nothing consumes them yet.
