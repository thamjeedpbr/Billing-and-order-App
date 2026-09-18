-- modules/lanes-field-sales.md — Lanes (van sales): routes, stops, reps, trips, and lane/trip stamps on the
-- commercial tables. Safe to re-run.

create table if not exists lanes (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),
  code text,
  name text not null,
  description text,
  status text not null default 'active',
  color text,
  price_group_id bigint references price_groups(id),
  schedule jsonb,
  created_by bigint references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz
);
create unique index if not exists lanes_code_uq on lanes (business_id, code) where deleted_at is null and code is not null;
create index if not exists lanes_business_status_idx on lanes (business_id, status);

create table if not exists lane_reps (
  lane_id bigint not null references lanes(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  is_default boolean not null default false
);
create unique index if not exists lane_reps_pk on lane_reps (lane_id, user_id);
-- One default lane per rep: new sales and collections default to it.
create unique index if not exists lane_reps_default_uq on lane_reps (user_id) where is_default;
create index if not exists lane_reps_user_idx on lane_reps (user_id);

create table if not exists lane_stops (
  id bigint generated always as identity primary key,
  lane_id bigint not null references lanes(id) on delete cascade,
  contact_id bigint not null references contacts(id),
  sequence int not null default 0,
  note text
);
create unique index if not exists lane_stops_uq on lane_stops (lane_id, contact_id);
create index if not exists lane_stops_lane_seq_idx on lane_stops (lane_id, sequence);
create index if not exists lane_stops_contact_idx on lane_stops (contact_id);

create table if not exists trips (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  lane_id bigint not null references lanes(id),
  rep_user_id bigint not null references users(id),
  trip_date date not null,
  started_at timestamptz,
  ended_at timestamptz,
  status text not null default 'in_progress',
  van_location_id bigint references locations(id),
  summary jsonb,
  notes text,
  created_by bigint references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz
);
create index if not exists trips_lane_date_idx on trips (lane_id, trip_date);
create index if not exists trips_rep_idx on trips (rep_user_id, trip_date);
-- A second "Start" on a lane resumes the rep's open run rather than opening a rival one.
create unique index if not exists trips_open_uq on trips (lane_id, rep_user_id) where status = 'in_progress';

create table if not exists trip_stops (
  id bigint generated always as identity primary key,
  trip_id bigint not null references trips(id) on delete cascade,
  contact_id bigint not null references contacts(id),
  sequence int not null default 0,
  status text not null default 'pending',
  skip_reason text,
  arrived_at timestamptz,
  left_at timestamptz,
  latitude numeric(10,7),
  longitude numeric(10,7),
  note text
);
create unique index if not exists trip_stops_uq on trip_stops (trip_id, contact_id);
create index if not exists trip_stops_trip_seq_idx on trip_stops (trip_id, sequence);

-- Where the sale was made and on whose round (Quikpair sales.lane_id / sale_latitude / sale_longitude).
alter table documents add column if not exists lane_id bigint references lanes(id);
alter table documents add column if not exists trip_id bigint references trips(id);
alter table documents add column if not exists geo_latitude numeric(10,7);
alter table documents add column if not exists geo_longitude numeric(10,7);
create index if not exists documents_trip_idx on documents (trip_id) where trip_id is not null;

alter table payments add column if not exists lane_id bigint references lanes(id);
alter table payments add column if not exists trip_id bigint references trips(id);
create index if not exists payments_trip_idx on payments (trip_id) where trip_id is not null;

-- The Worker holds the service role and filters by business_id itself; RLS is on for the tablet/agent roles.
alter table lanes enable row level security;
alter table lane_reps enable row level security;
alter table lane_stops enable row level security;
alter table trips enable row level security;
alter table trip_stops enable row level security;
