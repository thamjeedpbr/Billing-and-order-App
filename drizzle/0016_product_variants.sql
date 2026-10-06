-- Product variants (modules/products.md §Variants): a variant of a product's core item ("Broiler" → "Alpha", "Shawai")
-- is sold as "Broiler - Alpha". By default it follows the core's prices and sells from the core's stock; either can be
-- switched to its own. Existing variations keep their own price and stock. Safe to re-run.
alter table variations add column if not exists base_variation_id bigint references variations(id);
--> statement-breakpoint
alter table variations add column if not exists own_price boolean not null default true;
--> statement-breakpoint
alter table variations add column if not exists own_stock boolean not null default true;
--> statement-breakpoint
create index if not exists variations_base_idx on variations (base_variation_id) where base_variation_id is not null;
