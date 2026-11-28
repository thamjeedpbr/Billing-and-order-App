import { pgTable, text, integer, timestamp, boolean, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";

/**
 * docs/31 Part B — the WhatsApp module.
 *
 * `wa_channels` is a **control** table (CONTROL_ONLY in tenant-move): Super admin connects a number for a business, and the
 * webhook `/api/whatsapp/hook/<public_id>` finds the business through it before anything else. Credentials and the
 * webhook secret are sealed (lib/db/secret-box). The chats themselves live in the business's own database.
 */
export const waChannels = pgTable("wa_channels", {
  id: id(),
  publicId: text("public_id").notNull(),            // random, in the webhook URL
  businessId: fk("business_id").notNull(),          // no FK: the business row lives in its own database (docs/20)
  provider: text("provider").notNull(),             // quikpair | meta (msg91 | infobip later)
  label: text("label"),
  displayNumber: text("display_number"),            // "+91 94460 88633" as the provider gives it
  verifiedName: text("verified_name"),
  phoneNumberId: text("phone_number_id"),
  wabaId: text("waba_id"),
  credentialsSealed: text("credentials_sealed").notNull(),   // JSON of the provider's keys, sealed
  webhookSecretSealed: text("webhook_secret_sealed"),        // Quikpair whsec_ / Meta app secret, sealed
  verifyToken: text("verify_token"),                         // Meta's subscription check (shown to paste into the Meta app)
  webhookEndpointId: text("webhook_endpoint_id"),            // Quikpair's endpoint id, to remove it on disconnect
  status: text("status").notNull().default("connected"),     // connected | error | disconnected
  lastError: text("last_error"),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  createdBy: integer("created_by"),
  ...timestamps,
}, (t) => [
  uniqueIndex("wa_channels_public_uq").on(t.publicId),
  index("wa_channels_business_idx").on(t.businessId),
]);

/** One customer's chat on one connected number. `wa_id` is the customer's number in digits, as WhatsApp sends it. */
export const waConversations = pgTable("wa_conversations", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  channelId: fk("channel_id").notNull(),            // wa_channels.id (control DB, so no FK)
  waId: text("wa_id").notNull(),
  contactId: fk("contact_id").references(() => contacts.id),
  name: text("name"),                               // the WhatsApp profile name
  lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),   // free replies for 24 h after this
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  lastPreview: text("last_preview"),
  unread: integer("unread").notNull().default(0),
  needsReply: boolean("needs_reply").notNull().default(false),
  assignedUserId: fk("assigned_user_id").references(() => users.id),
  locationId: fk("location_id"),
  status: text("status").notNull().default("open"), // open | done
  ...timestamps,
}, (t) => [
  uniqueIndex("wa_conversations_uq").on(t.businessId, t.channelId, t.waId),
  index("wa_conversations_recent_idx").on(t.businessId, t.lastMessageAt),
]);

/**
 * Every message in and out. `provider_id` is the provider's own id (Quikpair `msg_…`, Meta's wamid); `wamid` is WhatsApp's.
 * Status events can name either, so both are unique per business. Media is copied once into the business's file store
 * (`media_key`, attachments bucket) by the `whatsapp_media` job; provider links expire.
 */
export const waMessages = pgTable("wa_messages", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  conversationId: fk("conversation_id").notNull().references(() => waConversations.id),
  providerId: text("provider_id"),
  wamid: text("wamid"),
  direction: text("direction").notNull(),           // in | out
  source: text("source").notNull(),                 // customer | staff | automation | bot | ai | api | business_app
  type: text("type").notNull(),                     // text | image | audio | video | document | sticker | location | contacts | interactive | button | reaction | template | unsupported
  body: text("body"),                               // text, caption, button title, template name
  payload: jsonb("payload").$type<Record<string, unknown>>(),
  mediaRef: text("media_ref"),                      // the provider's media id
  mediaKey: text("media_key"),                      // lib/files key once copied
  mediaMime: text("media_mime"),
  mediaName: text("media_name"),
  status: text("status"),                           // out: queued | sent | delivered | read | failed · in: null
  error: text("error"),
  sentByUserId: fk("sent_by_user_id").references(() => users.id),
  documentId: fk("document_id"),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),   // WhatsApp's time for inbound
  statusAt: timestamp("status_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("wa_messages_wamid_uq").on(t.businessId, t.wamid).where(sql`${t.wamid} is not null`),
  uniqueIndex("wa_messages_provider_uq").on(t.businessId, t.providerId).where(sql`${t.providerId} is not null`),
  index("wa_messages_conv_idx").on(t.conversationId, t.sentAt),
]);
