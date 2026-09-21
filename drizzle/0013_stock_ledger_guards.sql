-- The stock ledger is append-only (docs/03 §6): stock_levels is a cache of Σ stock_movements, and batches follow it.
-- On 2026-09-17 a manual TRUNCATE ... CASCADE emptied documents / movements / batches but not stock_levels (it has no
-- foreign key to documents), leaving levels that no ledger explains. These triggers refuse that class of edit:
--   * UPDATE / DELETE on stock_movements (the engine only ever inserts; a cancel inserts the opposite movement)
--   * TRUNCATE on any table of the ledger or the documents it hangs off
-- For a reviewed one-off repair, inside its own transaction: set local app.allow_ledger_rewrite = 'on';
-- Statement-level, so normal inserts pay nothing. Safe to re-run.
create or replace function forbid_ledger_rewrite() returns trigger language plpgsql as $$
begin
  if current_setting('app.allow_ledger_rewrite', true) = 'on' then return null; end if;
  raise exception '% on % is blocked: the stock ledger is append-only (docs/03 §6)', tg_op, tg_table_name
    using hint = 'Undo stock through the engine (cancel / adjustment). For a reviewed repair: set local app.allow_ledger_rewrite = ''on''';
end $$;
--> statement-breakpoint
drop trigger if exists stock_movements_append_only on stock_movements;
--> statement-breakpoint
create trigger stock_movements_append_only before update or delete on stock_movements
  for each statement execute function forbid_ledger_rewrite();
--> statement-breakpoint
do $$ declare t text; begin
  foreach t in array array['stock_movements','stock_levels','stock_layers','stock_layer_allocations','documents','document_lines','payments','payment_allocations'] loop
    execute format('drop trigger if exists %I on %I', t || '_no_truncate', t);
    execute format('create trigger %I before truncate on %I for each statement execute function forbid_ledger_rewrite()', t || '_no_truncate', t);
  end loop;
end $$;
