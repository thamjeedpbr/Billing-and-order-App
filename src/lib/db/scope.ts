/**
 * Which rows of a table belong to one business, for tables without a business_id of their own (reached through a
 * parent row). Used to move / export a business (services/tenant-move.ts) and to keep sync inside it (lib/sync).
 */
/** Tables reached through a parent row (no business_id of their own). `$b` = the business id. */
export const VIA_PARENT: Record<string, string> = {
  businesses: "id = $b",
  attribute_values: "attribute_set_id in (select id from attribute_sets where business_id = $b)",
  auth_audit: "user_id in (select id from users where business_id = $b)",
  contact_addresses: "contact_id in (select id from contacts where business_id = $b)",
  document_lines: "document_id in (select id from documents where business_id = $b)",
  journal_lines: "journal_id in (select id from journals where business_id = $b)",
  kitchen_events: "ticket_id in (select id from kitchen_tickets where business_id = $b)",
  kitchen_station_scopes: "station_id in (select id from kitchen_stations where business_id = $b)",
  kitchen_ticket_lines: "ticket_id in (select id from kitchen_tickets where business_id = $b)",
  lane_reps: "lane_id in (select id from lanes where business_id = $b)",
  lane_stops: "lane_id in (select id from lanes where business_id = $b)",
  payment_allocations: "payment_id in (select id from payments where business_id = $b)",
  // docs/38: a PC backup file's copies (one per backup place) belong to the file's business
  pc_backup_copies: "file_id in (select id from pc_backup_files where business_id = $b)",
  production_plan_links: "plan_id in (select id from production_plans where business_id = $b)",
  production_plan_target_links: "target_id in (select id from production_plan_targets where business_id = $b)",
  product_images: "product_id in (select id from products where business_id = $b)",
  product_locations: "product_id in (select id from products where business_id = $b)",
  product_racks: "product_id in (select id from products where business_id = $b)",
  recipe_ingredient_groups: "recipe_id in (select id from recipes where business_id = $b)",
  recipe_ingredients: "recipe_id in (select id from recipes where business_id = $b)",
  recipe_outputs: "recipe_id in (select id from recipes where business_id = $b)",
  role_permissions: "role_id in (select id from roles where business_id = $b)",
  stock_layer_allocations: "layer_id in (select id from stock_layers where business_id = $b)",
  stock_levels: "location_id in (select id from locations where business_id = $b)",
  trip_stops: "trip_id in (select id from trips where business_id = $b)",
  user_contact_access: "user_id in (select id from users where business_id = $b)",
  user_locations: "user_id in (select id from users where business_id = $b)",
  user_permission_overrides: "user_id in (select id from users where business_id = $b)",
  user_roles: "user_id in (select id from users where business_id = $b)",
  variation_prices: "variation_id in (select id from variations where business_id = $b)",
};

/** SQL condition: the rows of `table` that belong to business `bid`. */
export const scopeOf = (table: string, bid: number) => (VIA_PARENT[table] ?? "business_id = $b").replaceAll("$b", String(Math.trunc(bid)));
