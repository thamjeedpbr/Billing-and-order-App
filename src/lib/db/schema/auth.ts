import { pgTable, text, boolean, integer, numeric, timestamp, uuid, primaryKey, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, pct } from "./_shared";
import { businesses, locations } from "./tenant";

// modules/permissions-roles.md — RBAC
export const users = pgTable("users", {
  id: id(),
  // = auth.users.id (Supabase Auth owns credentials). null = a staff member who never signs in (docs/32 §1): no Auth
  // account, no password, no PIN; still payable, on the staff ledger, and named on expenses / commissions / HR.
  authUserId: uuid("auth_user_id").unique(),
  businessId: fk("business_id").references(() => businesses.id), // null = super admin
  username: text("username").notNull(),
  email: text("email"),
  firstName: text("first_name").notNull(),
  lastName: text("last_name"),
  mobile: text("mobile"),
  language: text("language").notNull().default("en"),
  isSuperAdmin: boolean("is_super_admin").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  allowLogin: boolean("allow_login").notNull().default(true),
  maxSalesDiscountPercent: numeric("max_sales_discount_percent", pct),
  maxRefundAmount: numeric("max_refund_amount", { precision: 18, scale: 4 }),
  isCommissionAgent: boolean("is_commission_agent").notNull().default(false),
  defaultLocationId: fk("default_location_id").references(() => locations.id),
  defaultStationId: fk("default_station_id"),
  // where this user lands after sign-in (lib/auth/landing.ts): auto | dashboard | pos | kds | queue | repairs | repair_new; null = as their role says
  homeScreen: text("home_screen"),
  // this user's POS screen: simple | classic; null = as their role says, else the business's choice (Settings › Business)
  posUiMode: text("pos_ui_mode"),
  // Desktop app (docs/18 §8): the PIN is the offline sign-in with the username; the password hash is the desktop's own
  // email/username + password login (setup A has no Supabase). Both scrypt (lib/desktop/local-auth.ts).
  servicePinHash: text("service_pin_hash"),
  passwordHash: text("password_hash"),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  /** "Sign out everywhere" (Settings › Users): a website sign-in made before this no longer counts (lib/auth/session.ts). */
  signedOutAt: timestamp("signed_out_at", { withTimezone: true }),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("users_username_uq").on(t.businessId, t.username).where(sql`deleted_at is null`),
]);

export const roles = pgTable("roles", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  description: text("description"),
  isSystem: boolean("is_system").notNull().default(false),
  isDefaultForNewUsers: boolean("is_default_for_new_users").notNull().default(false),
  // the start screen and POS screen of people with this role (lib/auth/landing.ts); a user's own choice wins
  homeScreen: text("home_screen").notNull().default("auto"),
  posUiMode: text("pos_ui_mode"),
  // days this role may edit / delete bills and correct payments: null = Settings › Business, 0 = never, -1 = any time (lib/sale-rules.ts)
  editDays: integer("edit_days"),
  ...timestamps,
  ...softDelete,
}, (t) => [uniqueIndex("roles_name_uq").on(t.businessId, t.name).where(sql`deleted_at is null`)]);

export const permissions = pgTable("permissions", {
  key: text("key").primaryKey(), // 'sale.create'
  module: text("module").notNull(),
  action: text("action").notNull(),
  label: text("label").notNull(),
  description: text("description"),
  groupLabel: text("group_label"),
  isDangerous: boolean("is_dangerous").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const rolePermissions = pgTable("role_permissions", {
  roleId: fk("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
  permissionKey: text("permission_key").notNull().references(() => permissions.key, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.roleId, t.permissionKey] })]);

export const userRoles = pgTable("user_roles", {
  userId: fk("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  roleId: fk("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.userId, t.roleId] })]);

export const userPermissionOverrides = pgTable("user_permission_overrides", {
  userId: fk("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  permissionKey: text("permission_key").notNull().references(() => permissions.key, { onDelete: "cascade" }),
  effect: text("effect").notNull(), // allow | deny (deny wins)
}, (t) => [primaryKey({ columns: [t.userId, t.permissionKey] })]);

export const userLocations = pgTable("user_locations", {
  userId: fk("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  locationId: fk("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.userId, t.locationId] })]);

export const authAudit = pgTable("auth_audit", {
  id: id(),
  userId: fk("user_id"),
  event: text("event").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});
