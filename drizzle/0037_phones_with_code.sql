-- docs/06 §17: every mobile number is stored WITH its country code ("+919876543210"). Numbers saved before this
-- rule were the business's own national number ("9876543210"): give them the business's dialling code (India for a
-- business without a country). Values that already start with "+", placeholders ("-", zeros) and free text that is
-- not a number are left as they are. "00…" becomes "+…"; a number typed with its code but no "+" gets just the "+".
-- Every database runs this same migration, so the rewrite is marked as not-for-sync (app.sync_origin, drizzle/custom/0004_sync.sql).
select set_config('app.sync_origin', 'migration', true);
--> statement-breakpoint
create or replace function _phone_with_code(v text, bid bigint) returns text language sql stable as $$
  select case
    when v is null or v !~ '^\s*[0-9][0-9 ()./-]*$' then v
    when regexp_replace(v, '\D', '', 'g') ~ '^0*$' then v
    when v ~ '^\s*00' then '+' || substr(regexp_replace(v, '\D', '', 'g'), 3)
    else coalesce((
      select case
        when length(x.n) between x.lo and x.hi then '+' || x.d || x.n
        when x.n like x.d || '%' and length(x.n) - length(x.d) between x.lo and x.hi then '+' || x.n
        else v end
      from (select ltrim(regexp_replace(v, '\D', '', 'g'), '0') as n, c.country_code as d,
                   coalesce((c.phone_validation->>'length')::int, (c.phone_validation->>'min_length')::int, 6) as lo,
                   coalesce((c.phone_validation->>'length')::int, (c.phone_validation->>'max_length')::int, 12) as hi
              from countries c
             where c.id = coalesce((select b.country_id from businesses b where b.id = bid), 22)) x), v)
  end
$$;
--> statement-breakpoint
update contacts set mobile = _phone_with_code(mobile, business_id) where mobile is distinct from _phone_with_code(mobile, business_id);
--> statement-breakpoint
update contacts set alternate_number = _phone_with_code(alternate_number, business_id) where alternate_number is distinct from _phone_with_code(alternate_number, business_id);
--> statement-breakpoint
update users set mobile = _phone_with_code(mobile, business_id) where mobile is distinct from _phone_with_code(mobile, business_id);
--> statement-breakpoint
update locations set mobile = _phone_with_code(mobile, business_id) where mobile is distinct from _phone_with_code(mobile, business_id);
--> statement-breakpoint
drop function _phone_with_code(text, bigint);
--> statement-breakpoint
select set_config('app.sync_origin', '', true);
