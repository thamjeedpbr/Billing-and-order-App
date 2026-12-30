select set_config('app.sync_apply', 'on', true);--> statement-breakpoint
-- 2026-12-29: working in every branch, the Branch reports and reports over every branch are the Admin's only
-- (src/lib/auth/permissions.ts ALL_BRANCH_KEYS). Taken off the ready-made roles that came with them; a role a business
-- made itself and what was allowed on one user stay. Everyone else sees the shops ticked on their user.
-- First: in a business with one shop there is nothing to choose, so its people with these roles and no shop ticked get
-- that shop, else they would be left with nothing. The uid is worked out from the user and the shop, so a shop PC and
-- the website make the same row and sync sees one, not two.
DO $$
DECLARE
  has_uid boolean := (select count(*) = 3 from information_schema.columns where table_schema = 'public' and column_name = 'uid' and table_name in ('user_locations', 'users', 'locations'));
  who text := $q$ from users u join locations l on l.business_id = u.business_id and l.deleted_at is null
    where u.deleted_at is null
      and (select count(*) from locations x where x.business_id = u.business_id and x.deleted_at is null) = 1
      and not exists (select 1 from user_locations ul where ul.user_id = u.id)
      and exists (select 1 from user_roles ur join roles r on r.id = ur.role_id join role_permissions rp on rp.role_id = r.id
        where ur.user_id = u.id and not r.is_system and r.name in ('Manager', 'Accountant', 'Viewer') and rp.permission_key in ('location.access_all', 'report.view_all_locations'))
    on conflict do nothing $q$;
BEGIN
  IF has_uid THEN
    EXECUTE 'insert into user_locations (user_id, location_id, uid) select u.id, l.id, md5(u.uid::text || l.uid::text)::uuid' || who;
  ELSE
    EXECUTE 'insert into user_locations (user_id, location_id) select u.id, l.id' || who;
  END IF;
END $$;--> statement-breakpoint
DELETE FROM "role_permissions" WHERE "permission_key" IN ('location.access_all', 'location.overview', 'report.view_all_locations')
  AND "role_id" IN (SELECT "id" FROM "roles" WHERE NOT "is_system" AND "name" IN ('Manager', 'Accountant', 'Viewer'));
