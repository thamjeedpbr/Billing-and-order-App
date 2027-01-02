# 03 — PostgreSQL Database Schema

Derived from the live `aipos` MySQL schema, cleaned up. Conventions:

- `id bigint generated always as identity` primary keys; a `public_id` (short ULID) only where a record is exposed in URLs/links (invoices).
- Every tenant table: `business_id bigint not null references businesses(id)`.
- `created_at timestamptz default now()`, `updated_at timestamptz`, `deleted_at timestamptz` (soft delete) on master data; **no soft delete on financial documents** — they get `status = 'cancelled'`.
- Money: `numeric(18,4)`. Quantity: `numeric(18,4)`. Percent: `numeric(7,4)`.
- Enums implemented as Postgres `enum` types (listed at top). Prefer adding values via migration over free-text `varchar`.
- Custom fields: `custom_fields jsonb default '{}'` + `custom_field_definitions` table.
- Naming: snake_case, plural tables, singular FK names.

Sections: [Enums](#enums) · [Tenant & auth](#1-tenant--auth) · [Master data](#2-master-data) · [Contacts](#3-contacts) · [Products & pricing](#4-products--pricing) · [Documents (sales/purchases/returns)](#5-documents) · [Stock](#6-stock) · [Payments](#7-payments) · [Numbering, custom fields, audit](#8-system) · [Views for reports](#9-reporting-views) · [Index strategy](#10-indexes)

---

## Enums

```sql
create type contact_kind        as enum ('customer','supplier','both');
create type contact_entity      as enum ('individual','business');
create type pay_term_unit       as enum ('days','months');
create type product_type        as enum ('single','variable','combo');
create type tax_mode            as enum ('inclusive','exclusive');
create type barcode_type        as enum ('C128','C39','EAN13','EAN8','UPCA','UPCE');
create type price_type          as enum ('fixed','percentage');
create type discount_type       as enum ('fixed','percentage');
create type doc_type            as enum (
  'sale','sale_return','quotation','sales_order',
  'purchase','purchase_return','purchase_order','purchase_requisition',
  'stock_adjustment','stock_conversion','stock_transfer','stock_transfer_request','opening_stock','production',
  'expense','opening_balance','ledger_discount'
);
create type doc_status          as enum ('draft','ordered','pending','received','final','completed','cancelled');
create type payment_status      as enum ('paid','partial','due');
create type payment_direction   as enum ('in','out');            -- in = money received, out = money paid
-- payment methods are a business-defined table (payment_methods), not an enum — see modules/payments.md §1
create type stock_move_type     as enum (
  'purchase','purchase_return','sale','sale_return',
  'adjustment_in','adjustment_out','transfer_in','transfer_out','opening',
  'production_in','production_out'
);
create type costing_method      as enum ('fifo','avco');
create type register_status     as enum ('open','closed');
```

---

## 1. Tenant & auth

```sql
create table businesses (
  id                 bigint generated always as identity primary key,
  name               text not null,
  country_id         bigint references countries(id),             -- §2a; null = made before countries (India)
  currency_code      char(3) not null default 'INR',
  currency_symbol    text not null default '₹',
  currency_placement text not null default 'before',            -- before|after
  currency_precision smallint not null default 2,
  quantity_precision smallint not null default 2,
  time_zone          text not null default 'Asia/Kolkata',
  date_format        text not null default 'dd/MM/yyyy',
  fy_start_month     smallint not null default 4,               -- India FY = April
  tax_label_1        text, tax_number_1 text,                    -- e.g. GSTIN
  tax_label_2        text, tax_number_2 text,
  default_sales_tax_id bigint,                                   -- fk added later
  sell_price_tax     tax_mode not null default 'inclusive',
  default_profit_percent numeric(7,4) not null default 0,
  costing_method     costing_method not null default 'fifo',
  sku_prefix         text,
  enable_product_expiry boolean not null default false,
  stop_selling_before_days int not null default 0,
  transaction_edit_days int not null default 30,
  logo_url           text,
  settings           jsonb not null default '{}',                -- pos_settings, receipt, modules toggles
  is_active          boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

create table locations (                       -- reference: business_locations
  id            bigint generated always as identity primary key,
  business_id   bigint not null references businesses(id),
  code          text,                          -- short code e.g. KOC-01
  name          text not null,
  address_line_1 text, address_line_2 text, city text, state text, country text, zip_code text,
  mobile text, email text, website text,
  invoice_scheme_id bigint,                    -- fk later
  sale_invoice_layout_id bigint,
  default_price_group_id bigint,               -- fk later (selling price group)
  default_payment_account_ids jsonb not null default '{}',   -- {cash: id, card: id, upi: id}
  receipt_printer jsonb not null default '{}', -- {type: 'browser'|'network', width: 80}
  switched_off boolean not null default false,   -- turned off in Super admin: nothing new is made here (docs/19 §14)
  is_active     boolean not null default true,
  targets jsonb not null default '{}',         -- monthly targets (modules/branches.md §Targets)
  custom_fields jsonb not null default '{}',
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);

create table users (
  id            bigint generated always as identity primary key,
  auth_user_id  uuid not null unique,                            -- = auth.users.id (Supabase Auth owns credentials)
  business_id   bigint references businesses(id),              -- null for super admin
  username      text not null,
  email         text,
  first_name    text not null, last_name text,
  mobile        text,
  language      text not null default 'en',
  is_super_admin boolean not null default false,
  is_active     boolean not null default true,
  allow_login   boolean not null default true,
  max_sales_discount_percent numeric(7,4),
  is_commission_agent boolean not null default false,
  commission_percent numeric(7,4) not null default 0,
  default_location_id bigint references locations(id),
  default_station_id bigint,                     -- their kitchen display
  home_screen text, pos_ui_mode text,            -- start screen / POS screen; null = as their role says
  last_login_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz,
  unique (business_id, username), unique (business_id, email)
);

-- Full RBAC DDL (roles, permissions, role_permissions, user_roles, user_permission_overrides, user_locations, user_price_groups, auth_audit) in modules/permissions-roles.md
create table roles (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null, description text,
  is_system boolean not null default false,
  is_default_for_new_users boolean not null default false,
  home_screen text not null default 'auto',     -- start screen: auto | dashboard | pos | kds | queue
  pos_ui_mode text,                              -- simple | classic; null = business default
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index roles_name_uq on roles (business_id, name) where deleted_at is null;
create table permissions (                        -- seeded, global
  key text primary key,                           -- 'sale.create', 'product.view', ...
  module text not null, description text
);
create table role_permissions (
  role_id bigint references roles(id) on delete cascade,
  permission_key text references permissions(key) on delete cascade,
  primary key (role_id, permission_key)
);
create table user_roles (
  user_id bigint references users(id) on delete cascade,
  role_id bigint references roles(id) on delete cascade,
  primary key (user_id, role_id)
);
create table user_locations (                     -- reference: permission 'location.N'
  user_id bigint references users(id) on delete cascade,
  location_id bigint references locations(id) on delete cascade,
  primary key (user_id, location_id)
);
create table sessions (                           -- Auth.js database sessions
  id text primary key, user_id bigint not null references users(id) on delete cascade,
  expires_at timestamptz not null, created_at timestamptz not null default now()
);
```

### 2a. Countries (platform reference data)

```sql
create table countries (                          -- no business_id: the same rows, same ids, in every database
  id                bigint generated always as identity primary key,
  name              text not null unique,
  code              char(2) not null unique,      -- ISO 3166-1 alpha-2 (IN, AE)
  country_code      text not null,                -- dialling code without "+" (91, 971)
  flag_icon         text,
  phone_validation  jsonb,                        -- national number: length | min_length+max_length, pattern, example
  currency_code     char(3) not null default 'INR',
  currency_symbol   text not null default '₹',
  currency_name     text,
  currency_decimals smallint not null default 2,
  currency_position text not null default 'before',
  time_zone         text not null default 'Asia/Kolkata',
  is_active         boolean not null default true,  -- shown in the pickers
  sort_order        integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz
);
-- plans.country_id bigint references countries(id): a plan priced for one country; null = every country
```

- Same shape as Quikpair's `countries` (its `CountrySeeder`: 69 countries; India and the Gulf active). Rows come from
  `src/lib/countries-data.ts` through migration `0036_countries_seed` with **fixed ids**, so `businesses.country_id`
  means the same country in the control database, every business database and the desktop app. The app reads the same
  bundled list at run time (phone checks in the browser need no round trip); `tests/countries.test.ts` keeps table and
  list equal. To change a country: edit the list, add a migration that upserts it.
- Picking a country (Super admin › New business, Settings › Business, desktop first-run setup) fills `currency_code`,
  `currency_symbol`, `currency_placement`, `currency_precision` and `time_zone` as **defaults** — the business can change
  them afterwards. The country itself decides the mobile prefix and rules (docs/06 §17).
- Not synced (`LOCAL_TABLES`) and not copied when a business moves (`tenant-move.ts CONTROL_ONLY`): every database
  already has the rows from its migrations.

---

## 2. Master data

> **Tax:** the simple `tax_rates`/`tax_group_members` below is superseded by the dynamic engine in [modules/tax-and-invoice-templates.md](modules/tax-and-invoice-templates.md) (`tax_components`, `tax_categories`, `tax_rules`, `document_line_taxes`). `products.tax_id` / `document_lines.tax_id` / `documents.tax_id` become `tax_category_id`. Kept here only for readability.

```sql
create table tax_rates (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,                              -- 'GST 18%'
  rate numeric(7,4) not null,                      -- 18.0000
  is_group boolean not null default false,         -- CGST+SGST group
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index tax_rates_name_uq on tax_rates (business_id, name) where deleted_at is null;
create table tax_group_members (                   -- reference: group_sub_taxes
  group_tax_id bigint references tax_rates(id) on delete cascade,
  member_tax_id bigint references tax_rates(id) on delete cascade,
  primary key (group_tax_id, member_tax_id)
);

create table units (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null, short_name text not null,
  allow_decimal boolean not null default false,
  base_unit_id bigint references units(id),        -- sub-unit: Box → Piece
  base_unit_multiplier numeric(18,4),              -- 1 Box = 12 Pieces
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index units_short_name_uq on units (business_id, short_name) where deleted_at is null;

create table brands (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null, description text,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index brands_name_uq on brands (business_id, name) where deleted_at is null;

-- models of a brand (migration 0107). Not used since 0110: repairs have their own lists (repair_brands …, end of this block)
create table brand_models (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  brand_id bigint not null references brands(id),
  name text not null,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index brand_models_name_uq on brand_models (brand_id, name) where deleted_at is null;

-- repair prices (migration 0110, modules/repair.md §Repair prices); all also have created_at / updated_at.
-- updated_at stays empty until a person changes the row (sync reads that)
create table repair_brands (id bigint generated always as identity primary key, business_id bigint not null references businesses(id),
  name text not null, seed_key text /* line of the ready-made list */, deleted_at timestamptz);           -- one live lower(name), one seed_key per business
create table repair_models (id bigint generated always as identity primary key, business_id bigint not null references businesses(id),
  brand_id bigint not null references repair_brands(id), category text not null /* item type key */, name text not null,
  seed_key text, deleted_at timestamptz);                                                                  -- one live (brand, category, lower(name))
create table repair_charge_types (id bigint generated always as identity primary key, business_id bigint not null references businesses(id),
  name text not null, sort_order int not null, on_new_jobs boolean not null, deleted_at timestamptz);
create table repair_model_charges (id bigint generated always as identity primary key, business_id bigint not null references businesses(id),
  model_id bigint not null references repair_models(id), charge_type_id bigint not null references repair_charge_types(id),
  price_group_id bigint references price_groups(id) /* null = Normal */, amount numeric(18,4) /* inc. tax, null = no price */);
create unique index repair_model_charges_uq on repair_model_charges (model_id, charge_type_id, coalesce(price_group_id, 0));
-- 0111: an issue is a charge type; which items it is for, and its default charge per price group
alter table repair_charge_types add column used_for text[];   -- item keys (phone, laptop…); null = all items
create table repair_charge_defaults (id bigint generated always as identity primary key, business_id bigint not null references businesses(id),
  charge_type_id bigint not null references repair_charge_types(id), price_group_id bigint references price_groups(id),   -- null = Normal
  amount numeric(18,4));   -- null = no default
create unique index repair_charge_defaults_uq on repair_charge_defaults (charge_type_id, coalesce(price_group_id, 0));

create table categories (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  parent_id bigint references categories(id),      -- null = top level (reference used parent_id = 0)
  name text not null, code text, description text,
  sort_order int not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index categories_name_uq on categories (business_id, coalesce(parent_id,0), name) where deleted_at is null;

create table customer_groups (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,
  discount_percent numeric(7,4) not null default 0,   -- reference: amount + price_calculation_type
  price_group_id bigint,                              -- fk to price_groups (added after)
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index customer_groups_name_uq on customer_groups (business_id, name) where deleted_at is null;

-- payment_methods, account_types, payment_accounts, account_transactions: full DDL in modules/payments.md (§1–2).
create table payment_accounts (                      -- reference: accounts (cash drawer, bank, UPI); see modules/payments.md
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),
  name text not null, account_number text, bank_name text, ifsc text, upi_id text,
  account_type_id bigint,                            -- fk account_types (2-level: Cash / Bank / Petty cash ...)
  opening_balance numeric(18,4) not null default 0, opening_date date,
  note text, is_closed boolean not null default false,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);

create table expense_categories (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  parent_id bigint references expense_categories(id),
  name text not null, code text,
  deleted_at timestamptz
);
```

---

## 3. Contacts

```sql
create table contacts (
  id            bigint generated always as identity primary key,
  business_id   bigint not null references businesses(id),
  kind          contact_kind not null,               -- customer | supplier | both
  entity_type   contact_entity not null default 'individual',
  code          text,                                -- reference: contact_id (human ID e.g. CO0001)
  business_name text,                                -- reference: supplier_business_name
  prefix text, first_name text, last_name text,
  display_name  text generated always as (
     coalesce(nullif(business_name,''), trim(concat_ws(' ', prefix, first_name, last_name)))
  ) stored,
  email         text,
  mobile        text not null,
  alternate_number text, landline text,
  tax_number    text,                                -- GSTIN
  dob           date,
  customer_group_id bigint references customer_groups(id),
  price_group_id    bigint,                          -- optional override of customer group's price group
  pay_term_number int, pay_term_unit pay_term_unit,
  credit_limit  numeric(18,4),
  opening_balance numeric(18,4) not null default 0,  -- stored as an 'opening_balance' document too
  opening_balance_type text not null default 'receivable',   -- receivable | payable (Quikpair)
  public_token  text unique,                         -- permanent statement magic link (/s/c/<token>), rotatable
  public_token_rotated_at timestamptz,
  is_default    boolean not null default false,      -- Walk-in customer
  is_active     boolean not null default true,
  notes         text,
  custom_fields jsonb not null default '{}',
  created_by    bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index contacts_code_uq on contacts (business_id, code) where deleted_at is null and code is not null;
create index contacts_search_idx on contacts using gin (
  to_tsvector('simple', coalesce(display_name,'')||' '||coalesce(mobile,'')||' '||coalesce(email,'')||' '||coalesce(tax_number,''))
);

create table contact_addresses (                     -- billing + shipping (reference had 1 shipping text field)
  id bigint generated always as identity primary key,
  contact_id bigint not null references contacts(id) on delete cascade,
  label text not null default 'Billing',             -- Billing | Shipping | Warehouse ...
  line_1 text, line_2 text, landmark text, city text, state text, country text, zip_code text,
  is_default_billing boolean not null default false,
  is_default_shipping boolean not null default false
);

create table user_contact_access (                   -- restrict sales reps to their own customers
  user_id bigint references users(id) on delete cascade,
  contact_id bigint references contacts(id) on delete cascade,
  primary key (user_id, contact_id)
);
```

> **Balance is not stored on the contact.** The reference keeps `contacts.balance` and mutates it; it drifts. We compute due from `documents.grand_total − paid_total` (see view `contact_balances`). Because `paid_total` is maintained per document, the view is a cheap indexed sum per contact (`documents_contact_idx`), not a scan of payments. For > 1M documents, switch to a `contact_balance_cache` table updated in the same transaction as documents/allocations.

---

## 4. Products & pricing

```sql
create table products (
  id            bigint generated always as identity primary key,
  business_id   bigint not null references businesses(id),
  name          text not null,
  type          product_type not null default 'single',
  sku           text not null,                        -- parent SKU
  barcode_type  barcode_type not null default 'C128',
  unit_id       bigint not null references units(id),
  secondary_unit_id bigint references units(id),
  brand_id      bigint references brands(id),
  category_id   bigint references categories(id),
  sub_category_id bigint references categories(id),
  tax_id        bigint references tax_rates(id),
  tax_mode      tax_mode not null default 'inclusive',
  hsn_code      text,                                 -- NEW (India GST)
  manage_stock  boolean not null default true,        -- reference: enable_stock
  alert_quantity numeric(18,4),
  track_batches boolean not null default false,
  track_expiry  boolean not null default false,
  expiry_period int, expiry_period_unit pay_term_unit,   -- shelf life → auto expiry from mfg date
  expiry_alert_days int,
  enable_serial_numbers boolean not null default false,
  warranty_id   bigint,                               -- fk later
  weight        numeric(18,4),
  description   text,
  image_url     text,
  not_for_selling boolean not null default false,
  is_active     boolean not null default true,
  custom_fields jsonb not null default '{}',
  created_by    bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index products_sku_uq on products (business_id, sku) where deleted_at is null;
create index products_search_idx on products using gin (to_tsvector('simple', name||' '||sku));

create table product_locations (                      -- which locations may sell/stock this product
  product_id bigint references products(id) on delete cascade,
  location_id bigint references locations(id) on delete cascade,
  primary key (product_id, location_id)
);

create table product_images (
  id bigint generated always as identity primary key,
  product_id bigint not null references products(id) on delete cascade,
  url text not null, sort_order int not null default 0
);

-- Variation attribute templates (reference: variation_templates + variation_value_templates)
create table attribute_sets (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,                                 -- 'Size', 'Colour'
  unique (business_id, name)
);
create table attribute_values (
  id bigint generated always as identity primary key,
  attribute_set_id bigint not null references attribute_sets(id) on delete cascade,
  value text not null, sort_order int not null default 0,
  unique (attribute_set_id, value)
);

-- Every product has ≥1 variation. Single products have one variation named 'DUMMY' (hidden in UI),
-- exactly like the reference — keeps every stock/price/line table pointing at variation_id only.
create table variations (
  id            bigint generated always as identity primary key,
  business_id   bigint not null references businesses(id),     -- denormalised for unique SKU per tenant + RLS
  product_id    bigint not null references products(id) on delete cascade,
  name          text not null default 'DUMMY',        -- 'Red / XL'
  sku           text not null,                        -- reference: sub_sku
  attribute_values jsonb not null default '{}',       -- {"Size":"XL","Colour":"Red"}
  purchase_price_exc numeric(18,4) not null default 0,   -- default_purchase_price
  purchase_price_inc numeric(18,4) not null default 0,   -- dpp_inc_tax
  profit_percent     numeric(7,4)  not null default 0,
  sell_price_exc     numeric(18,4) not null default 0,   -- default_sell_price
  sell_price_inc     numeric(18,4) not null default 0,   -- sell_price_inc_tax
  combo_items        jsonb,                              -- for type='combo': [{variation_id, qty}]
  barcode            text,                              -- EAN if different from sku
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index variations_sku_uq on variations (business_id, sku) where deleted_at is null;   -- SKU scanned at POS, unique per tenant
create index variations_product_idx on variations(product_id);

create table product_racks (
  business_id bigint not null references businesses(id),
  product_id bigint references products(id) on delete cascade,
  location_id bigint references locations(id) on delete cascade,
  rack text, row_no text, position text,
  primary key (product_id, location_id)
);

-- ===== Pricing groups (reference: selling_price_groups + variation_group_prices) =====
create table price_groups (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,                                  -- 'Retail', 'Wholesale', 'Distributor'
  description text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index price_groups_name_uq on price_groups (business_id, name) where deleted_at is null;
create table variation_prices (
  variation_id   bigint references variations(id) on delete cascade,
  price_group_id bigint references price_groups(id) on delete cascade,
  price_type     price_type not null default 'fixed',  -- fixed price, or % off default sell price
  value          numeric(18,4) not null,               -- price_inc_tax when fixed; percent when percentage
  primary key (variation_id, price_group_id)
);
alter table customer_groups add foreign key (price_group_id) references price_groups(id);
alter table contacts add foreign key (price_group_id) references price_groups(id);
alter table locations add foreign key (default_price_group_id) references price_groups(id);

-- Scheduled / promotional discounts (reference: discounts + discount_variations)
create table discounts (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),
  name text not null,
  brand_id bigint references brands(id), category_id bigint references categories(id),
  price_group_id bigint references price_groups(id),
  discount_type discount_type not null, amount numeric(18,4) not null,
  priority int not null default 0,
  starts_at timestamptz, ends_at timestamptz,
  applies_to_customer_groups boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz
);
create table discount_variations (
  discount_id bigint references discounts(id) on delete cascade,
  variation_id bigint references variations(id) on delete cascade,
  primary key (discount_id, variation_id)
);

create table warranties (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null, description text,
  duration int not null, duration_unit text not null   -- days|months|years
);
alter table products add foreign key (warranty_id) references warranties(id);
```

---

## 5. Documents

One slim header table for all commercial documents + one unified line table. Type-specific data lives in nullable columns grouped by prefix or in `meta jsonb`. This keeps the contact ledger and reports simple (one table) **without** the reference's 150 columns.

```sql
create table documents (                              -- reference: transactions
  id             bigint generated always as identity primary key,
  public_id      text not null unique,               -- ULID generated in app (or gen_random_uuid()); used for /invoice/{public_id} links
  business_id    bigint not null references businesses(id),
  location_id    bigint references locations(id),
  type           doc_type not null,
  status         doc_status not null,
  sub_type       text,                                -- sale: 'pos'|'invoice'; quotation: 'quotation'|'proforma'
  contact_id     bigint references contacts(id),
  customer_group_id bigint references customer_groups(id),
  price_group_id bigint references price_groups(id),  -- price group used for this sale
  doc_no         text,                                -- invoice_no / ref_no (from number_sequences)
  reference_no   text,                                -- supplier's bill no, PO no, etc.
  doc_date       timestamptz not null,
  due_date       date,                                -- computed from pay terms
  parent_id      bigint references documents(id),     -- return → original doc; invoice → quotation; transfer pair
  -- money
  subtotal       numeric(18,4) not null default 0,    -- total_before_tax (sum of line totals incl. line tax)
  discount_type  discount_type, discount_value numeric(18,4) not null default 0,
  discount_amount numeric(18,4) not null default 0,   -- resolved amount
  tax_id         bigint references tax_rates(id),     -- order-level tax
  tax_amount     numeric(18,4) not null default 0,
  shipping_charges numeric(18,4) not null default 0,
  other_charges  jsonb not null default '[]',         -- [{label:'Packing', amount: 50}] (reference: additional_expense_key_1..4)
  round_off      numeric(18,4) not null default 0,
  grand_total    numeric(18,4) not null default 0,    -- final_total
  paid_total     numeric(18,4) not null default 0,    -- maintained from payment_allocations
  payment_status payment_status not null default 'due',
  -- shipping (sales)
  shipping_address text, shipping_status text, delivered_to text, delivery_date date,
  -- misc
  commission_agent_id bigint references users(id),
  expense_category_id bigint references expense_categories(id),   -- type='expense'
  asset_ledger_id bigint references ledgers(id),                  -- type='expense' that bought a shop asset: its Fixed Assets ledger, in place of a category
  expense_for_user_id bigint references users(id),
  exchange_rate  numeric(18,6) not null default 1,
  notes          text,                                -- printed on invoice
  staff_note     text,                                -- internal
  attachment_url text,
  custom_fields  jsonb not null default '{}',
  meta           jsonb not null default '{}',         -- transfer_to_location_id, adjustment_reason, etc.
  created_by     bigint not null references users(id),
  finalised_at   timestamptz, cancelled_at timestamptz, cancelled_reason text,
  created_at timestamptz not null default now(), updated_at timestamptz
);
create unique index documents_docno_uq on documents (business_id, type, doc_no) where doc_no is not null;
create index documents_list_idx    on documents (business_id, type, status, doc_date desc);
create index documents_contact_idx on documents (contact_id, doc_date desc);
create index documents_location_idx on documents (location_id, doc_date desc);
create index documents_parent_idx  on documents (parent_id);

create table document_lines (                         -- reference: transaction_sell_lines + purchase_lines + stock_adjustment_lines
  id             bigint generated always as identity primary key,
  document_id    bigint not null references documents(id) on delete cascade,
  line_no        int not null,
  product_id     bigint not null references products(id),
  variation_id   bigint not null references variations(id),
  parent_line_id bigint references document_lines(id),   -- combo children
  description    text,
  quantity       numeric(18,4) not null,
  unit_id        bigint references units(id),         -- sub-unit used on this line
  unit_multiplier numeric(18,4) not null default 1,   -- qty in base unit = quantity * unit_multiplier
  unit_price_before_discount numeric(18,4) not null default 0,
  line_discount_type discount_type, line_discount_value numeric(18,4) not null default 0,
  unit_price_exc numeric(18,4) not null default 0,    -- after line discount, before tax
  tax_id         bigint references tax_rates(id),
  unit_tax       numeric(18,4) not null default 0,    -- item_tax
  unit_price_inc numeric(18,4) not null default 0,
  line_total     numeric(18,4) not null default 0,    -- quantity * unit_price_inc
  -- batch / expiry (purchase, opening, transfer, adjustment, production output; copied onto sale lines when a batch is picked)
  lot_number     text, mfg_date date, expiry_date date,
  -- returns / transfers
  quantity_returned numeric(18,4) not null default 0,
  quantity_received numeric(18,4),                     -- stock transfers: received at destination
  layer_id       bigint,                               -- batch/layer picked at source (transfer, manual batch pick on sale)
  -- ordering links (PO → purchase, SO/quotation → invoice)
  source_line_id bigint references document_lines(id),
  quantity_fulfilled numeric(18,4) not null default 0,
  discount_id    bigint references discounts(id),
  serial_numbers text[],
  -- manufacturing (type='production')
  is_output      boolean not null default false,       -- true = finished-goods/by-product line, false = ingredient line
  expected_qty   numeric(18,4),                        -- outputs: planned yield (quantity = actual good qty)
  wasted_qty     numeric(18,4) not null default 0,     -- outputs: units lost
  cost_share_percent numeric(7,4),                     -- outputs: share of batch cost used for this batch
  recipe_group_id bigint,                              -- fk to recipe_ingredient_groups (see §6b)
  -- NOTE: kitchen per-line state lives in kitchen_ticket_lines (modules/kitchen-orders.md), NOT here,
  --       to stop this table growing into the reference's 150-column problem.
  note           text,
  unique (document_id, line_no)
);
create index document_lines_variation_idx on document_lines (variation_id);
create index document_lines_document_idx  on document_lines (document_id);

create table document_line_warranties (
  line_id bigint references document_lines(id) on delete cascade,
  warranty_id bigint references warranties(id),
  primary key (line_id)
);
```

**Type → allowed status** — enforced in the service layer **and** by a DB constraint:
```sql
alter table documents add constraint documents_type_status_chk check (
  (type = 'sale'             and status in ('draft','final','cancelled')) or
  (type = 'quotation'        and status in ('draft','final','cancelled')) or
  (type = 'sales_order'      and status in ('draft','confirmed','in_progress','ready','partially_invoiced','invoiced','delivered','served','completed','cancelled')) or
  (type = 'purchase_order'   and status in ('draft','pending_approval','approved','rejected','returned','ordered','cancelled')) or
  (type = 'purchase'         and status in ('ordered','pending','partially_received','received','cancelled')) or
  (type = 'purchase_order'   and status in ('draft','pending_approval','approved','rejected','returned','ordered','cancelled')) or
  (type = 'production'       and status in ('draft','final','cancelled')) or
  (type = 'stock_transfer'   and status in ('draft','in_transit','partially_received','received','cancelled')) or
  (type = 'purchase_requisition' and status in ('draft','submitted','approved','partially_approved','rejected','returned','in_procurement','partially_fulfilled','fulfilled','closed','cancelled')) or
  (type = 'stock_transfer_request' and status in ('draft','submitted','approved','partially_approved','rejected','in_fulfilment','fulfilled','partially_fulfilled','closed','cancelled')) or
  (type = 'stock_adjustment' and status in ('draft','pending_approval','final','cancelled')) or
  (type = 'stock_conversion' and status in ('final','cancelled')) or
  (type in ('sale_return','purchase_return','opening_stock','expense','opening_balance','ledger_discount') and status in ('final','cancelled'))
);
```

| type | statuses |
|---|---|
| expense | draft, submitted, approved, rejected, final, cancelled (see modules/expenses.md) |
| sale | draft, final, cancelled |
| quotation | draft (quotation/proforma), final = converted, cancelled |
| sales_order | draft, confirmed, in_progress, ready, partially_invoiced, invoiced, delivered, served, completed, cancelled (modules/sales-orders.md) |
| purchase_order | ordered, completed, cancelled |
| purchase | ordered, partially_received, received, cancelled (+ `pending` only if the business enables bill-before-goods) — one document for PO → receipt |
| sale_return / purchase_return | final, cancelled |
| purchase_order (only when PO-approval add-on is on; otherwise unused) | draft, pending_approval, approved, rejected, returned, ordered, cancelled |
| purchase_requisition (add-on) | draft, submitted, approved, partially_approved, rejected, returned, in_procurement, partially_fulfilled, fulfilled, closed, cancelled |
| stock_transfer_request | draft, submitted, approved, partially_approved, rejected, in_fulfilment, fulfilled, partially_fulfilled, closed, cancelled |
| stock_transfer | draft, in_transit, partially_received, received, cancelled |
| stock_adjustment | draft, pending_approval, final, cancelled |
| stock_conversion | final, cancelled (raw → ready product, cost-neutral; created automatically on kitchen cancels) |
| opening_stock | final, cancelled |
| production | draft, final, cancelled |
| expense / opening_balance / ledger_discount | final, cancelled |

---

## 6. Stock

The biggest structural change. The reference mutates `variation_location_details.qty_available` and reconciles via `purchase_lines.quantity_sold` and the mapping table. We use an **append-only ledger** plus a cached level table and explicit cost layers.

```sql
create table stock_movements (
  id             bigint generated always as identity primary key,
  business_id    bigint not null references businesses(id),
  location_id    bigint not null references locations(id),
  variation_id   bigint not null references variations(id),
  product_id     bigint not null references products(id),
  type           stock_move_type not null,
  quantity       numeric(18,4) not null,             -- +in / -out (base unit)
  unit_cost      numeric(18,4),                      -- cost per unit for inbound moves
  document_id    bigint references documents(id),
  document_line_id bigint references document_lines(id),
  moved_at       timestamptz not null,
  created_by     bigint references users(id),
  created_at     timestamptz not null default now()
);
create index stock_movements_var_loc_idx on stock_movements (variation_id, location_id, moved_at);
create index stock_movements_doc_idx     on stock_movements (document_id);

create table stock_levels (                           -- reference: variation_location_details (cache)
  variation_id  bigint references variations(id) on delete cascade,
  location_id   bigint references locations(id) on delete cascade,
  product_id    bigint not null references products(id),
  qty_on_hand   numeric(18,4) not null default 0,
  qty_reserved  numeric(18,4) not null default 0,     -- open sales orders (modules/sales-orders.md); available = on_hand − reserved
  updated_at    timestamptz not null default now(),
  primary key (variation_id, location_id)
);
-- qty_on_hand is updated in the same DB transaction as the stock_movement insert
-- (service layer, `update ... set qty_on_hand = qty_on_hand + $1`), with a nightly job that
-- recomputes from stock_movements and reports drift. Never edited by hand.

-- FIFO cost layers (reference: purchase_lines with quantity_sold + transaction_sell_lines_purchase_lines)
create table stock_layers (
  id             bigint generated always as identity primary key,
  business_id    bigint not null references businesses(id),
  location_id    bigint not null references locations(id),
  variation_id   bigint not null references variations(id),
  source_line_id bigint references document_lines(id),   -- purchase / opening / adjustment-in / transfer-in line
  received_at    timestamptz not null,
  unit_cost      numeric(18,4) not null,                 -- purchase price exc tax, landed
  qty_in         numeric(18,4) not null,
  qty_remaining  numeric(18,4) not null,
  lot_number text, mfg_date date, expiry_date date,     -- the layer IS the batch; same lot_number on two receipts = two layers
  not_resalable boolean not null default false
);
create index stock_layers_lot_idx on stock_layers (variation_id, location_id, lot_number);
create index stock_layers_expiry_idx on stock_layers (expiry_date) where qty_remaining > 0 and expiry_date is not null;
create index stock_layers_fifo_idx on stock_layers (variation_id, location_id, received_at) where qty_remaining > 0;

create table stock_layer_allocations (                  -- reference: transaction_sell_lines_purchase_lines
  id             bigint generated always as identity primary key,
  layer_id       bigint not null references stock_layers(id),
  document_line_id bigint not null references document_lines(id),   -- sale / adjustment-out / transfer-out line
  quantity       numeric(18,4) not null,
  unit_cost      numeric(18,4) not null,               -- frozen for COGS
  qty_returned   numeric(18,4) not null default 0
);
create index stock_layer_alloc_line_idx on stock_layer_allocations (document_line_id);
```

Gross profit for a sale = Σ(line revenue exc tax) − Σ(allocations.quantity × allocations.unit_cost). With `costing_method = 'avco'`, allocations still get written but `unit_cost` is the running average at the time of sale. Sale returns restore the consumed layers (negative allocation rows on the return line); purchase returns reduce the specific purchase's layer. Worked example in 06-business-rules.md §4.

---

## 6b. Manufacturing (recipes / BOM)

Full spec in [modules/manufacturing.md](modules/manufacturing.md). Production orders are `documents` of type `production` with **one or more `is_output` lines** (primary product + by-products, each stocked in at its allocated unit cost) and N ingredient lines (stock out via FIFO).

```sql
create table recipes (                                   -- multi-output BOM (e.g. copra → coconut oil + oil cake)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,
  cost_allocation text not null default 'manual_percent',-- manual_percent | by_sale_value | primary_only
  production_cost_type text not null default 'fixed',    -- fixed | percentage | per_unit
  production_cost numeric(18,4) not null default 0,
  ingredients_cost numeric(18,4) not null default 0,     -- cached preview
  batch_cost numeric(18,4) not null default 0,
  instructions text,                                     -- how to prepare it (optional)
  make_when_sold boolean not null default true,          -- sold past its stock: made with the bill, when the business has that on
  print_instructions boolean not null default true,      -- on the kitchen slip, when POS settings prints them
  is_active boolean not null default true,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index recipes_name_uq on recipes (business_id, name) where deleted_at is null;
create table recipe_outputs (
  id bigint generated always as identity primary key,
  recipe_id bigint not null references recipes(id) on delete cascade,
  product_id bigint not null references products(id),
  variation_id bigint not null references variations(id),
  quantity numeric(18,4) not null,
  unit_id bigint references units(id), unit_multiplier numeric(18,4) not null default 1,
  cost_share_percent numeric(7,4) not null default 100,
  is_primary boolean not null default false,
  is_default_for_variation boolean not null default false,
  sort_order int not null default 0,
  unique (recipe_id, variation_id)                       -- many recipes per product, many products per recipe
);
create unique index recipe_outputs_primary_uq on recipe_outputs (recipe_id) where is_primary;
create unique index recipe_outputs_default_uq on recipe_outputs (variation_id) where is_default_for_variation;
create index recipe_ingredients_variation_idx on recipe_ingredients (variation_id);
-- a product may be an output of one recipe and an ingredient of another (intermediate goods); cycles rejected on save
create table recipe_ingredient_groups (
  id bigint generated always as identity primary key,
  recipe_id bigint not null references recipes(id) on delete cascade,
  name text not null, description text, sort_order int not null default 0
);
create table recipe_ingredients (
  id bigint generated always as identity primary key,
  recipe_id bigint not null references recipes(id) on delete cascade,
  group_id bigint references recipe_ingredient_groups(id) on delete set null,
  variation_id bigint not null references variations(id),
  quantity numeric(18,4) not null,
  unit_id bigint references units(id), unit_multiplier numeric(18,4) not null default 1,
  waste_percent numeric(7,4) not null default 0,
  sort_order int not null default 0
);
alter table document_lines add foreign key (recipe_group_id) references recipe_ingredient_groups(id);
-- output lines carry expected_qty, wasted_qty, cost_share_percent (see document_lines);
-- production document meta: {recipe_id, batch_multiplier, production_cost, production_cost_type, cost_allocation, recipe_snapshot}
```

---

## 6c. Kitchen orders, printers, print queue

Full DDL and rationale in [modules/kitchen-orders.md](modules/kitchen-orders.md): `kitchen_stations`, `printers`, `print_agents`, `print_jobs`, `tables_`, `modifier_sets`/`modifier_options`/`product_modifier_sets`, `kitchen_tickets`, `kitchen_events`, plus kitchen columns on `documents`, `document_lines`, `products`, `categories`; enums `kitchen_line_status`, `print_job_status`.

---

## 6d. Lanes, sharing, wallets, commissions, serials, terminals

`pos_terminals`, `customer_feedback` (modules/sales.md §Customer display) · `approval_rules` (modules/purchases.md §Requisitions — shared by requisitions, expenses, transfer requests) · `stock_adjustment_reasons`, `stock_counts`, `stock_count_lines`, `stock_transfer_discrepancies` (modules/inventory.md) · `stock_reservations`, `production_order_links` (modules/sales-orders.md) · `display_screens`, `delivery_zones` + delivery/order columns on documents (now on the sales_order) (modules/kitchen-orders.md §1, §5b) · `scales` (modules/kitchen-orders.md §4c) ·

`contact_wallet_transactions` (modules/contacts.md §Wallet) · `commission_rules`, `commission_entries`, `commission_payouts` (modules/commissions.md) · `product_serials`, `product_serial_holds` (modules/products.md §Serials) · `user_dashboard_layouts` (modules/dashboard.md) · `businesses.enabled_modules jsonb` · `countries` seed table (code, name, dial_code, currency_code).


`lanes`, `lane_reps`, `lane_stops`, `trips`, `trip_stops`, `users.default_lane_id`, `documents/payments.lane_id + trip_id`, `contact_addresses.latitude/longitude` — see [modules/lanes-field-sales.md](modules/lanes-field-sales.md). `share_links`, `share_logs`, `message_templates`, `contacts.whatsapp_opt_out` — see the Sharing section of [modules/contacts.md](modules/contacts.md).

## 6e. Shop-type modules: serials, repair, used devices, rental (doc 25)

Full DDL is in the module docs; summary of what is added:

| Table / column | Purpose | Spec |
|---|---|---|
| `product_serials` (+ `serial_2`, `unit_cost`, `layer_id`, `margin_scheme`, extended status list) | one row per serialised unit | modules/products.md §Serial numbers |
| `product_serial_events` | append-only serial history | modules/products.md |
| `serial_holds` (replaces `product_serial_holds`) | maintenance / quotation / sales-order holds | modules/rental.md |
| `products.is_used`, `products.is_rentable`, `products.rental_tracking`, `products.rental_deposit`, `products.rent_tax_category_id`, `products.rental_insurance_terms` | product flags | modules/used-devices.md, rental.md |
| `locations.is_rental_fleet` | stock kept for rent; never sold from | modules/rental.md |
| `businesses.shop_type` | preset used at creation | doc 25 §3.1 |
| `documents.stock_on_draft`, `documents.capitalised`; `sub_type` values `repair`, `repair_inspection`, `rental`, `used_buy` | draft job bill moves stock; refurbish expense capitalised | modules/repair.md, used-devices.md |
| `payments.purpose` (`payment` \| `deposit`), `payments.ref_type`, `payments.ref_id` | repair/rental advances and rental deposits (deposits are excluded from the wallet balance) | modules/rental.md |
| `attachments` (entity, entity_id, kind, storage_key …) | photos and ID proofs for jobs, used phones, hand-over/return | doc 25 M0 |
| `repair_jobs`, `repair_status_events`, `repair_settings_lists` | repair | modules/repair.md |
| `repair_warranty_claims` | each time a repair warranty was claimed: date, problem, what was done or the new job | modules/repair.md |
| `repair_layouts`, `repair_layout_versions`, `repair_layout_choices` | own job card / sticker layouts, their old versions, and the one each branch prints (`location_id` null = all branches) | modules/repair.md §Print layouts |
| `used_device_details`, `used_device_questions` | used devices | modules/used-devices.md |
| `rental_rates`, `rental_addons`, `rental_orders`, `rental_lines`, `rental_line_addons`, `rental_bookings` (exclusion constraint, `btree_gist`), `rental_extensions` | rental | modules/rental.md |
| number sequences `repair` (JOB-), `used_buy` (UD-), `rental` (RENT-) | seeded when the module is switched on | — |

---

## 7. Payments

```sql
create table payments (                                 -- reference: transaction_payments
  id             bigint generated always as identity primary key,
  business_id    bigint not null references businesses(id),
  location_id    bigint references locations(id),
  contact_id     bigint references contacts(id),
  direction      payment_direction not null,           -- in (from customer) / out (to supplier)
  payment_method_id bigint not null references payment_methods(id),   -- business-defined (cash, UPI, card, cheque, ...)
  account_id     bigint references payment_accounts(id),
  amount         numeric(18,4) not null check (amount > 0),
  paid_at        timestamptz not null,
  reference_no   text,                                  -- cheque no, UPI ref, card txn id
  card_details   jsonb,                                 -- {last4, type, holder}
  note           text,
  attachment_url text,
  is_change_return boolean not null default false,      -- POS change given back (reference: is_return)
  is_refund boolean not null default false, refund_of_payment_id bigint references payments(id),
  cash_register_id bigint,                              -- fk later
  created_by     bigint not null references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create index payments_contact_idx on payments (contact_id, paid_at desc);
-- drizzle/0019: payments.voucher_id (Money window voucher) + payments.transfer_id (both legs of an account transfer)
-- drizzle/0020: ledgers (chart ledgers: name, group_key, opening_balance, opening_dc), journals (JV-…), journal_lines (dr_key, cr_key, amount), payments.ledger_key — modules/accounting.md
-- drizzle/0108: fixed_assets (name, ledger_id, document_id of its purchase, cost, in_use_from, method none|straight|reducing, life_years, yearly_rate, scrap_value, opening_depreciation, opening_upto), depreciation_entries (asset_id, month, amount, journal_id, reversal_journal_id; one live row per asset and month) — modules/accounting.md §Fixed assets
-- money_vouchers(id, business_id, location_id, direction in|out, doc_no RV-/PV-, voucher_date, total, note, created_by, cancelled_at,
--   reason self|branch|master|adjust|share, to_location_id, to_account_id, confirmed_at, confirmed_by) — modules/payments.md §3a, §3e
-- drizzle/0122: money_days(id, business_id, location_id, day, status open|closed|verified, opened_at/by, opening_expected, opening_counted, opening_note, opening_payment_id,
--   closed_at/by, checks jsonb, denominations jsonb, note, closing_payment_id, verified_at/by); unique (business_id, location_id, day) — modules/payments.md §3f
-- drizzle/0123: repair_pushes(id, business_id, event_id → repair_status_events, subscription_id → push_subscriptions, created_at; unique event + subscription), push_subscriptions.orders / .repairs. Website only. modules/repair.md §Phone alerts

-- One payment can settle many documents; one document can be settled by many payments.
create table payment_allocations (
  payment_id   bigint references payments(id) on delete cascade,
  document_id  bigint references documents(id),
  amount       numeric(18,4) not null check (amount > 0),
  primary key (payment_id, document_id)
);
-- Unallocated remainder of a payment = payments.amount - Σ allocations  → "advance / credit on account".
-- documents.paid_total and payment_status are recomputed from allocations in the same transaction.

create table cash_registers (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  user_id bigint not null references users(id),
  status register_status not null default 'open',
  opened_at timestamptz not null default now(), opening_amount numeric(18,4) not null default 0,
  closed_at timestamptz, closing_amount numeric(18,4), expected_amount numeric(18,4),
  denominations jsonb, closing_note text
);
alter table payments add foreign key (cash_register_id) references cash_registers(id);
```

---

## 8. System

```sql
-- Race-safe document numbering (reference: invoice_schemes + reference_counts)
create table number_sequences (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),          -- null = business-wide
  doc_type doc_type not null,
  name text not null,
  prefix text not null default '',                      -- 'INV-', 'PO-'
  pattern text not null default '{prefix}{yy}{mm}-{seq}',  -- tokens: prefix, yyyy, yy, mm, fy, seq
  seq_padding smallint not null default 4,
  next_number bigint not null default 1,
  reset_period text not null default 'never',           -- never | yearly | fy | monthly
  last_reset_key text,
  is_default boolean not null default false
);
alter table locations add foreign key (invoice_scheme_id) references number_sequences(id);
-- Allocation: `update number_sequences set next_number = next_number + 1 where id=$1 returning next_number - 1`
-- inside the document transaction — atomic, no gaps under concurrency.

-- Superseded by document_templates / template_versions / template_assignments in modules/tax-and-invoice-templates.md
create table invoice_layouts (                            -- reference: invoice_layouts (80 columns → jsonb)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,
  template text not null default 'a4_classic',            -- a4_classic | thermal_80 | thermal_58 | a5
  config jsonb not null default '{}',                     -- headings, labels, show_* flags, logo, footer, QR
  is_default boolean not null default false
);
alter table locations add foreign key (sale_invoice_layout_id) references invoice_layouts(id);

create table custom_field_definitions (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  entity text not null,                                   -- contact | product | sale | purchase | location
  key text not null, label text not null,
  field_type text not null default 'text',                -- text|number|date|select|boolean
  options jsonb, is_required boolean not null default false,
  show_on_invoice boolean not null default false, sort_order int not null default 0,
  unique (business_id, entity, key)
);

create table attachments (                                -- reference: media + document_and_notes
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  entity text not null, entity_id bigint not null,        -- 'document', 'contact', 'product'
  url text not null, file_name text not null, mime_type text, size_bytes int,
  title text, note text, is_private boolean not null default false,
  uploaded_by bigint references users(id), created_at timestamptz not null default now()
);
create index attachments_entity_idx on attachments (entity, entity_id);

create table audit_logs (                                 -- reference: activity_log
  id bigint generated always as identity primary key,
  business_id bigint not null,
  user_id bigint, entity text not null, entity_id bigint not null,
  action text not null,                                   -- created | updated | status_changed | deleted | payment_added
  changes jsonb,                                          -- {field: [old, new]}
  ip text, created_at timestamptz not null default now()
);
create index audit_logs_entity_idx on audit_logs (entity, entity_id, created_at desc);

create table imports (                                    -- CSV import jobs with row-level results
  id bigint generated always as identity primary key,
  business_id bigint not null, entity text not null, file_url text not null,
  status text not null default 'pending', total_rows int, ok_rows int, error_rows int,
  errors jsonb, created_by bigint, created_at timestamptz not null default now(), finished_at timestamptz
);
```

---

## 9. Reporting views

Keep reports declarative. Examples (Drizzle can select from views):

```sql
create view contact_balances as
select c.id as contact_id, c.business_id,
  coalesce(sum(case when d.type in ('sale','purchase_return','opening_balance') and c.kind<>'supplier'
                    then d.grand_total - d.paid_total end),0)
  - coalesce(sum(case when d.type in ('sale_return') then d.grand_total - d.paid_total end),0) as customer_due,
  coalesce(sum(case when d.type in ('purchase','sale_return') and c.kind<>'customer'
                    then d.grand_total - d.paid_total end),0)
  - coalesce(sum(case when d.type in ('purchase_return') then d.grand_total - d.paid_total end),0) as supplier_due
from contacts c
left join documents d on d.contact_id = c.id and d.status in ('final','received')
group by c.id;

create view sale_line_profit as
select dl.id as line_id, d.id as document_id, d.business_id, d.location_id, d.doc_date, d.contact_id,
       dl.product_id, dl.variation_id, dl.quantity,
       dl.quantity * dl.unit_price_exc                                as revenue_exc_tax,
       coalesce(sum(a.quantity * a.unit_cost),0)                      as cogs,
       dl.quantity * dl.unit_price_exc - coalesce(sum(a.quantity*a.unit_cost),0) as gross_profit
from document_lines dl
join documents d on d.id = dl.document_id and d.type='sale' and d.status='final'
left join stock_layer_allocations a on a.document_line_id = dl.id
group by dl.id, d.id;

create view stock_report as
select sl.*, p.name as product_name, v.name as variation_name, v.sku, v.sell_price_inc, v.purchase_price_exc,
       sl.qty_on_hand * v.purchase_price_exc as stock_value_cost,
       sl.qty_on_hand * v.sell_price_inc    as stock_value_sale
from stock_levels sl join variations v on v.id = sl.variation_id join products p on p.id = sl.product_id;
```

Materialise `daily_sales_summary (business_id, location_id, day, invoices, gross, discount, tax, net, cogs, profit)` refreshed by a job; the dashboard reads it.

---

## 10. Indexes & performance notes

- Composite indexes shown above cover list pages (`business_id, type, status, doc_date`).
- Full-text GIN on products and contacts for the POS search box; add `pg_trgm` for `ilike '%abc%'` on sku/mobile.
- Partial unique index on `variations.sku` where not deleted → instant barcode lookup.
- Reports: always filter by `business_id` + date range first; add `(business_id, doc_date)` where missing.
- Use `numeric` everywhere for money; never `double` (reference used `double(5,2)` for customer group amount — a bug waiting to happen).
- Consider table partitioning of `stock_movements` and `audit_logs` by month once > 10M rows.
