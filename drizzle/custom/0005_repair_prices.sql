-- Repair prices (0110, modules/repair.md §Repair prices): first rows for every business. Idempotent; runs after 0004, which
-- gives the tables their uid. A row made here gets a uid worked out from what it stands for, so the website and a shop PC
-- that both run this make the same row, not two. A uid that is there already (renamed or removed since) is left alone.
-- No updated_at: nobody touched the row yet, and sync (engine.ts READY_MADE) never puts it over an edited one.
do $$
begin
  -- Labour and Diagnosis
  insert into repair_charge_types (uid, business_id, name, sort_order)
  select md5(b.uid::text || ':repair_charge:' || t.key)::uuid, b.id, t.name, t.pos
    from businesses b cross join (values ('labour', 'Labour', 0), ('diagnosis', 'Diagnosis', 1)) t(key, name, pos)
   where not exists (select 1 from repair_charge_types x where x.business_id = b.id)
     and not exists (select 1 from sync_closed c where c.business_id = b.id)
  on conflict do nothing;

  -- the brands that have models (Products › Brands and models before 0110), then their models
  insert into repair_brands (uid, business_id, name, created_at)
  select md5(b.uid::text || ':repair')::uuid, b.business_id, b.name, b.created_at
    from (select distinct on (business_id, lower(name)) * from brands where deleted_at is null
            and exists (select 1 from brand_models m where m.brand_id = brands.id and m.deleted_at is null) order by business_id, lower(name), id) b
   where not exists (select 1 from sync_closed c where c.business_id = b.business_id)
     and not exists (select 1 from repair_brands x where x.uid = md5(b.uid::text || ':repair')::uuid or (x.business_id = b.business_id and x.deleted_at is null and lower(x.name) = lower(b.name)))
  on conflict do nothing;

  -- a model's category: the kind of item it came in as most, else the first item type switched on, else phone
  insert into repair_models (uid, business_id, brand_id, category, name, created_at)
  select md5(m.uid::text || ':repair')::uuid, m.business_id, rb.id, coalesce(
           (select j.device_type from repair_jobs j where j.business_id = m.business_id and j.deleted_at is null and lower(j.brand) = lower(m.brand) and lower(j.model) = lower(m.name)
             group by j.device_type order by count(*) desc, j.device_type limit 1),
           (select t.v ->> 'key' from businesses b, jsonb_array_elements(case when jsonb_typeof(b.settings -> 'repair' -> 'itemTypes') = 'array' then b.settings -> 'repair' -> 'itemTypes' else '[]'::jsonb end) with ordinality t(v, n)
             where b.id = m.business_id and t.v ->> 'on' = 'true' order by t.n limit 1), 'phone'), m.name, m.created_at
    from (select distinct on (bm.business_id, lower(br.name), lower(bm.name)) bm.*, br.name as brand from brand_models bm join brands br on br.id = bm.brand_id
           where bm.deleted_at is null and br.deleted_at is null order by bm.business_id, lower(br.name), lower(bm.name), bm.id) m
    join repair_brands rb on rb.business_id = m.business_id and rb.deleted_at is null and lower(rb.name) = lower(m.brand)
   where not exists (select 1 from sync_closed c where c.business_id = m.business_id)
     and not exists (select 1 from repair_models x where x.uid = md5(m.uid::text || ':repair')::uuid or (x.brand_id = rb.id and x.deleted_at is null and lower(x.name) = lower(m.name)))
  on conflict do nothing;
end $$;
