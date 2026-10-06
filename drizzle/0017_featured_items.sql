-- Featured items (modules/products.md §Featured): a core item or a variant can be starred; the POS opens on the ★ Featured tab. Safe to re-run.
alter table variations add column if not exists is_featured boolean not null default false;
