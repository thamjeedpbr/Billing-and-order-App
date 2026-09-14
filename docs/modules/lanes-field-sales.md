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
7. **Permissions** (Quikpair names kept): `lane.view`, `lane.view_assigned_only`, `lane.manage`, `lane.assign_reps`, `lane.reports.own`, `lane.reports.all`, `lane.dashboard_widget`, `trip.start|end`, `trip.view_own|view_all`.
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
