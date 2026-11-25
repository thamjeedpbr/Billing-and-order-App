import { pgTable, text, integer, timestamp, index, uniqueIndex, uuid, boolean, jsonb, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";

// docs/26 — AI connector (MCP). Control database only: a bearer token is looked up before we know which business's
// database to open (the same reason as login_directory). The user lives in the business's database, so `user_id` is
// a plain number with no foreign key; `auth_user_id` is the login, the same in every database.

/** One row per connected assistant: an OAuth connection (Claude, ChatGPT …) or a personal access token. */
export const aiConnections = pgTable("ai_connections", {
  id: id(),
  publicId: uuid("public_id").notNull().defaultRandom(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull(),
  authUserId: uuid("auth_user_id").notNull(),
  /** OAuth client (docs/26 slice 2); null for a personal token. */
  clientId: text("client_id"),
  name: text("name").notNull(),
  type: text("type").notNull().$type<"oauth" | "token">(),
  access: text("access").notNull().$type<"read" | "write">(),
  /** First characters of the token, to tell tokens apart on screen — never enough to use it. */
  tokenPrefix: text("token_prefix").notNull(),
  /** sha256 of the access token; the token itself is shown once and never stored. */
  accessTokenHash: text("access_token_hash").notNull(),
  /** null = no expiry (a personal token made without one). */
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
  refreshTokenHash: text("refresh_token_hash"),
  /** The refresh token rotated away last; using it again after the grace window revokes the connection. */
  prevRefreshTokenHash: text("prev_refresh_token_hash"),
  refreshRotatedAt: timestamp("refresh_rotated_at", { withTimezone: true }),
  refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  lastUsedIp: text("last_used_ip"),
  lastUserAgent: text("last_user_agent"),
  callsCount: integer("calls_count").notNull().default(0),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: fk("revoked_by"),
  /** Why it was closed when it wasn't the user's own Disconnect (slice 4): a super admin's reason, a blocked app, a replayed token. */
  revokedReason: text("revoked_reason"),
  ...timestamps,
}, (t) => [
  uniqueIndex("ai_connections_public_uq").on(t.publicId),
  uniqueIndex("ai_connections_access_uq").on(t.accessTokenHash),
  uniqueIndex("ai_connections_refresh_uq").on(t.refreshTokenHash).where(sql`refresh_token_hash is not null`),
  index("ai_connections_prev_refresh_idx").on(t.prevRefreshTokenHash).where(sql`prev_refresh_token_hash is not null`),
  index("ai_connections_business_idx").on(t.businessId, t.userId),
]);

/** One row per tool call — what was asked and how it went; never the request or the answer. */
export const aiToolCalls = pgTable("ai_tool_calls", {
  id: id(),
  connectionId: fk("connection_id").notNull().references(() => aiConnections.id),
  businessId: fk("business_id").notNull(),
  userId: fk("user_id").notNull(),
  tool: text("tool").notNull(),
  /** The action, report or record type the call reached (e.g. `sales.list`, `report:profit-loss`). */
  target: text("target"),
  isError: boolean("is_error").notNull().default(false),
  /** Short reason when refused or failed (permission, validation, not found) — never a stack trace. */
  error: text("error"),
  durationMs: integer("duration_ms").notNull().default(0),
  /** Writes only (slice 3): SHA-256 of the action name + input, so the same change isn't made twice by a retry. */
  inputHash: text("input_hash"),
  /** Writes only: what the change made or touched, e.g. `customer:12`, `sale:40`. */
  result: text("result"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ai_tool_calls_connection_idx").on(t.connectionId, t.createdAt),
  index("ai_tool_calls_input_idx").on(t.connectionId, t.inputHash).where(sql`input_hash is not null`),
  index("ai_tool_calls_business_idx").on(t.businessId, t.createdAt),
]);

/** docs/26 slice 2 — OAuth clients, made by dynamic client registration (RFC 7591) when an AI app first connects. */
export const oauthClients = pgTable("oauth_clients", {
  id: id(),
  clientId: text("client_id").notNull(),
  /** sha256 of the secret, for clients that registered as confidential; null = public client (PKCE only). */
  secretHash: text("secret_hash"),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").notNull().$type<string[]>(),
  authMethod: text("auth_method").notNull().$type<"none" | "client_secret_post" | "client_secret_basic">(),
  clientUri: text("client_uri"),
  registrationIp: text("registration_ip"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  /** Blocked by a super admin (slice 4): it can't sign in again and its connections were closed. */
  blockedAt: timestamp("blocked_at", { withTimezone: true }),
  blockedReason: text("blocked_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("oauth_clients_client_uq").on(t.clientId)]);

/** Short-lived authorization codes (10 minutes, one use), from an approved consent screen. */
export const oauthCodes = pgTable("oauth_codes", {
  id: id(),
  codeHash: text("code_hash").notNull(),
  clientId: text("client_id").notNull(),
  businessId: fk("business_id").notNull(),
  userId: fk("user_id").notNull(),
  authUserId: uuid("auth_user_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  access: text("access").notNull().$type<"read" | "write">(),
  resource: text("resource"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  /** The connection the code was exchanged for — revoked if the code is ever presented again. */
  connectionId: fk("connection_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("oauth_codes_hash_uq").on(t.codeHash), index("oauth_codes_expires_idx").on(t.expiresAt)]);

/**
 * A change an assistant is making or has just made: claimed (one insert, so only one caller wins) BEFORE the action
 * runs. The audit row in ai_tool_calls is written after the reply, so two identical confirmed changes sent at the same
 * moment (a client's time-out and its retry) both passed the repeat check and made two bills. A claim is given up when
 * the action fails, lapses after the repeat window, and old ones are swept by the daily ai_prune job.
 */
export const aiWriteClaims = pgTable("ai_write_claims", {
  connectionId: fk("connection_id").notNull().references(() => aiConnections.id, { onDelete: "cascade" }),
  inputHash: text("input_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.connectionId, t.inputHash] })]);
