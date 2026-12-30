# 31 — Per-business storage and backup from Super admin, and the WhatsApp module

Status (2026-11-28): **Part A (S1) built.** Part B: **W1 built** (§B9: server side and screens, from the approved mock-up `docs/mockups/whatsapp-inbox.html`). Mock-ups come before code.

Decided 2026-11-28:

- **Build order:** storage & backup (S1) first, then WhatsApp.
- **Providers:** **Quikpair + Meta direct** first. MSG91 / Infobip come later, on the same driver interface. "Jupyter" is skipped for now.
- **AI for orders:** **only the connected assistant** (docs/26 MCP). There is no AI key or model call inside the app. B7 below is written that way.
- **Voice notes:** played back only. Transcription is decided later.

What this covers:

- **Part A:** Super admin sets, for each business, where its files go and where its backups go. This works the way the database is set up today (docs/20).
- **Part B:** a new optional module, **WhatsApp**, switched on by Super admin. It covers:
  - provider connection: Quikpair and Meta direct first, MSG91 and Infobip later;
  - an inbox;
  - automatic bill and receipt messages;
  - a bot and flows;
  - AI that turns a customer's text, photo or voice note into a sales order, then a bill.

References studied:

- `Clinic-Backend` / `Clinic-Frontend`: they use Quikpair or Meta, chosen per account.
- `Quikpair-Backend` / `Quikpair-Frontend`: the Quikpair public WhatsApp API, its inbox, self-service bot and Flows.

Neither project has AI on messages or campaigns. Neither assigns chats to staff, and both inboxes poll for new messages. Those parts are new here.

---

## Part A — Storage and backup per business

### A1. What exists today

| Piece | Where | Gap |
|---|---|---|
| File store per business (S3 API: R2, AWS, Supabase S3, B2, Wasabi, Spaces, MinIO) | `storage_configs` (control DB), `lib/files/*`, Settings › Storage, Super admin › Storage (default + list) | Only the business can set its own store. Super admin can only see the list. |
| Daily backup of each business | `backup_settings`, `backup_runs`, `services/backups.ts` (02:00 IST, kept N days) | Backups always go into the business's **file store** (`exports` bucket). They can't go to a separate place, and there is no second copy. |

### A2. What changes

Mock-up: [mockups/super-admin-storage-backup.html](mockups/super-admin-storage-backup.html). It has five screens: the tab, the destination form, test restore, the business's locked Settings › Storage, and the platform Storage list.

**Super admin › Businesses › (business) › new tab "Storage & backup"**, next to the Data tab. It has three boxes.

1. **File storage**
   - Choices:
     - "Use the platform default";
     - "Its own store": the same `StorageForm` (presets R2 / S3 / Supabase S3 / B2 / Wasabi / Spaces / Other), saved to the business's `storage_configs` row.
   - Kept from today: Test connection, then the copy of existing files to the new store (copy status shown).
   - The business's own Settings › Storage stays, but Super admin can **lock** it with `storage_configs.locked_by_admin`. Locked, the business sees "Managed by your provider".
2. **Backup destination**
   - Choices:
     - "Same as file storage" (today's behaviour);
     - "A separate store": its own S3-compatible bucket, e.g. the business's own R2 or Supabase project.
   - Optional **second copy**: a backup is written to both places (3-2-1 rule). A failure in either one is shown.
   - Fields:
     - preset, endpoint, region, bucket, folder prefix, access key, secret (sealed);
     - optional **encryption passphrase** (AES-GCM on the .gz before upload; shown once; needed to restore).
3. **Backup schedule**
   - Fields: on/off, time of day (in the business's time zone), keep N days, keep monthly copies for N months.
   - Buttons: "Back up now" and "Test restore". Test restore restores the latest backup into a throw-away schema, checks the row counts, then drops the schema.
   - The run list shows the target and size, with a download link.

Schema (control DB):

```
backup_targets
  business_id      PK, 0 = platform default
  slot             'primary' | 'secondary'              (PK with business_id)
  mode             'files' | 's3'                       'files' = the business's file store
  preset, endpoint, region, bucket, prefix, access_key_id, secret_sealed, path_style
  passphrase_sealed                                     null = not encrypted
  last_ok_at, last_error, updated_by, timestamps
backup_settings   + run_at_local text ('02:00'), keep_monthly integer
backup_runs       + target text ('primary'|'secondary'), encrypted boolean
storage_configs   + locked_by_admin boolean
```

Code:

- `services/backups.ts` writes through a `backupStore(bid, slot)` helper instead of `uploadFile("exports", …)`. The rest stays the same.
- Super admin actions use a platform permission. Every change is written to the activity log.

Supabase as a backup target uses the Supabase Storage S3 preset that already exists. A **database-to-database** copy, a live replica Postgres, is out of scope for now. The export file restores with the desktop Restore / `boot.cjs restore` as today.

### A3. S1 as built (2026-11-28)

**Schema:** migration `0058_backup_targets`.

- New `backup_targets` table (PK business + slot).
- `backup_runs` gains `target`, `target_ref`, `encrypted`, `sha256`, `counts`, `checked_at` / `check_ok` / `check_note`.
- `backup_settings` gains `run_at` and `keep_monthly`.
- `storage_configs` gains `locked_by_admin`.
- `backup_targets` is control-only (tenant-move), so sealed keys never travel in an export.

**Code:**

| File | What it does |
|---|---|
| `lib/files/backup-format.ts` | Encryption, reading a backup back and counting its rows, checksum, comparison |
| `lib/files/backup-store.ts` | Destinations, `target_ref`, store check, passphrase maker |
| `services/backups.ts` | Made once, saved to each place; per-business time with DST-safe `zonedInstant`; monthly copies; check; download |
| `services/storage-backup-admin.ts` | Super admin actions and the platform overview |
| `components/admin/StorageBackupTab.tsx` | The new tab |

The `StorageForm` "admin" mode lets Super admin set a business's file store.

**Screens:**

- **Super admin › business › Storage & backup:** file store, Managed by you, destinations with second copy and encryption, schedule, check, the backups list.
- **Super admin › Storage:** one table of every business.
- **Settings › Storage:** read only when managed.
- **Settings › Backups:** shows where copies go; the keep time is read only when managed.

**Differences from the mock-up:**

- **Test restore** is a **check**: fetch → open → checksum → read every table → compare row counts with the counts when it was made. A real restore into a throw-away database isn't possible from the Worker (it can't create databases), so trial-balance and stock-value totals aren't compared.
- File-store size isn't shown, because the store isn't listed for its size. The platform table shows the last backup's size instead.

**Tests:**

- `tests/backup-format.test.ts`: file format, encryption.
- `tests/storage.test.ts`: time zones including London summer time, monthly copies.
- `tests/backups.test.ts` (DB, in-memory S3):
  - two destinations, encrypted second copy, generated passphrase;
  - a damaged copy fails its check;
  - a refusing second store: the first copy still works and the destination shows the error;
  - a replaced store;
  - keep days + monthly;
  - the hourly job doesn't repeat;
  - the overview row.

**Not done:**

- Super admin can't set a **platform default** backup destination (row 0). Only per business for now.
- The desktop Restore doesn't open **encrypted** files. Download them through the app, which opens them, or restore an unencrypted copy.

---

### A4. A second copy in Google Drive (2026-12-30)
- **Where:** the second copy only. Super admin › business › Storage & backup › + Second copy › **Google Drive**, or the company itself in Settings › Backups › **Connect Google Drive** (not offered when storage is "Managed by you", or when Super admin has set a second copy of another kind).
- **Google client:** a "Web application" OAuth client (`gdrive.web_client_id` / `_secret`, Super admin › Google Drive backups), redirect `APP_URL/api/backups/google/callback`, scope `drive.file`. The shop PCs' "Desktop app" client (docs/38 §14) is separate.
- **Sign-in:** `/api/backups/google/start` and `/callback` (`lib/files/gdrive-connect.ts`); PKCE, sealed state, 15 minutes. It makes `Quikpair backups / <business> #<id>` and tries a test file.
- **Storage:** `backup_targets` with mode `gdrive` (no migration): `access_key_id` = the Google account, `bucket` = folder id, `prefix` = folder name, `secret_sealed` = refresh token.
- **Behaviour:** as any second copy: encryption, keep times, checks. Downloads go through the server. A removed sign-in fails only this copy. Disconnect doesn't revoke at Google (that would end every company signed in with the same account).
- **Limit:** the sign-in comes back on `APP_URL`, so a company signed in on its own subdomain must start from the main address.
- Test: `tests/backups-gdrive.test.ts` (fake Google).

### A5. Platform backup (the main database itself)

Super admin › Storage & backups › **Platform backup**. Every day (at the Daily backups time, India time) the whole main database is dumped, encrypted with the platform passphrase, and saved to **every place listed**: any number of Google Drives and S3-type stores, plus the default store. It holds plans, payments, company database addresses, devices, settings, the sign-ins (`auth.users`, `auth.identities`) and the companies kept in the main database. Companies with their own database are not in it; they have their own backups. Queued jobs are left out, so a restore doesn't send old messages again.

- Each copy is read back from its place, decrypted and counted before it shows as **Checked**.
- Stored under business 0 in `backup_targets` (slot `key` = the passphrase) and `backup_runs`; no new tables. Keep times are the Daily backups defaults; the newest good copy of each place stays.
- The file is built and encrypted in the server's memory: fine at today's size, to be streamed if the database grows large.

**Keep outside this server:** the passphrase, and `DB_CRED_KEY` from `/etc/billing/billing.env`. Without the first the file can't be opened; without the second, saved passwords and database addresses inside it can't be read.

**Restore**

1. Create an empty database (a new Supabase project; use its session address, port 5432).
2. Check out the release that made the backup (or a newer one) and `pnpm install`.
3. Fetch a `platform-….backup.gz.enc` file from the Drive or bucket, then:

```bash
RESTORE_DATABASE_URL='postgresql://…' BACKUP_PASSPHRASE='…' pnpm db:restore:platform platform-YYYYMMDD-HHMM.backup.gz.enc
```

4. Point the app at it (database addresses and the Supabase Auth keys of the new project), with the **same `DB_CRED_KEY`**. People sign in with their old passwords.

The restore refuses a database that already has tables, and counts every table against the file. `tests/backups-platform.test.ts` runs a backup and a restore into a second database.

## Part B — WhatsApp module

### B1. Module and who can use it

- New entry in `lib/modules/registry.ts`: `{ key: "whatsapp", label: "WhatsApp", desc: "Chats, automatic bill and receipt messages, bot, orders from chat" }`.
- **Only Super admin switches it on**, through Plan, or Business › Plan › add/remove module (docs/19 §13). The business can't turn it on itself.
- **Online only.** It works for cloud and hybrid businesses while they have internet:
  - Webhooks always land on the website.
  - The desktop app shows the inbox only while it is online.
  - An offline-only business never sees the module.
- The existing **Settings › Messaging** (Meta templates for repair, rental and feedback) moves under this module. Its events become automations (B5). Existing settings are carried over: `businesses.settings.whatsapp` becomes a Meta channel.

### B2. Providers (one driver interface)

Super admin › Business › **WhatsApp** tab › "Connect a number". The provider choices:

| Provider | Credentials | Webhook | Notes |
|---|---|---|---|
| **Quikpair** (default) | API key `qp_wa_…` (abilities: messages, conversations, media, templates) | Registered **automatically**: `POST /webhook-endpoints {url, events}` returns a `whsec_` secret, which is sealed. Signature: `X-QuikPair-Signature: t=,v1=` (HMAC-SHA256 of `t.body`, 300 s window). | Base `https://backend.quikpair.com/api/v1/whatsapp`. Meta-shaped messages. `GET /account` checks the number. Media: `POST /media`, `GET /media/{id}`. Quota and billing headers. |
| **Meta Cloud API direct** | Phone number ID, WABA ID, permanent token, App secret | We show the URL and a verify token; you paste them into the Meta app. Verify with `X-Hub-Signature-256`. | Media: `GET /{media-id}` → URL → download with the token. |
| **MSG91** | Auth key, integrated number | Inbound URL pasted into the MSG91 panel | Templates are managed in MSG91 |
| **Gupshup** (later, if asked) | API key, app name, source number | Callback URL in the Gupshup app | Skipped for now (decided 2026-11-28) |
| **Infobip** | Base URL, API key, sender number | Inbound URL in the Infobip portal | |

The driver contract (`lib/whatsapp/drivers/*`) is modelled on Quikpair's `WhatsAppDriverContract`:

```ts
interface WaDriver {
  checkAccount(): Promise<{ number: string; name: string; quality?: string }>;
  registerWebhook?(url: string): Promise<{ secret: string; id: string }>;   // Quikpair only; others show the URL
  verifyWebhook(req: Request, raw: string): Promise<boolean>;
  parseWebhook(json: unknown): WaInbound[];          // normalised: message | status | echo | template_status
  send(msg: WaOutgoing): Promise<SendResult>;        // text | template | image | document | audio | interactive (buttons/list)
  markRead?(wamid: string): Promise<void>;
  fetchMedia(ref: string): Promise<{ bytes: Uint8Array; mime: string; filename?: string }>;
  templates(): Promise<WaTemplate[]>;                // read; create/update where the provider allows
}
```

- Everything is normalised into one message shape, close to Meta's, which Quikpair already uses.
- Today's `sendTemplate()` in `services/whatsapp.ts` becomes the Meta driver.

**Webhook routing.** One URL per channel: `/api/whatsapp/hook/<channel public id>`.

- The public id is looked up in the **control** DB (`wa_channels`), which gives the business. The request then runs inside `withBusiness()`, the same way `/s/<token>` does.
- The proxy skips auth for this path.
- Hooks are acknowledged fast. The work goes into the `jobs` queue: media download, AI, automations.

### B3. Data (control DB holds credentials, business DB holds chats)

```
control:  wa_channels   id, public_id, business_id, provider, label, display_number, phone_number_id,
                        credentials_sealed (json), webhook_secret_sealed, webhook_endpoint_id,
                        status (connected|error|disconnected), last_error, created_by, timestamps

business: wa_conversations  id, business_id, channel_id, wa_id (E.164), contact_id (matched by phone, docs/06 §17),
                            name, last_inbound_at (24 h window), last_message_at, unread, needs_reply,
                            assigned_user_id, location_id, label, bot_state jsonb, bot_paused_until, status (open|done)
          wa_messages       id, conversation_id, wamid, direction (in|out), source (customer|staff|automation|bot|ai|api|business_app),
                            type, body text, payload jsonb, media_key (lib/files key, attachments bucket), media_mime,
                            transcript text (voice → text), status (queued|sent|delivered|read|failed), error,
                            sent_by_user_id, document_id (bill/order it carried or created), created_at
          wa_templates      name, language, category, status, components jsonb, synced_at
          wa_automations    event, on, template, send_inside_window ('free'|'template'), attach_pdf, delay_min, conditions jsonb
          wa_bot            enabled, welcome, menu jsonb, keywords jsonb, hours jsonb, out_of_hours_text, handoff
          wa_flows          (B6, later) id, name, trigger, steps jsonb, on
          wa_order_drafts   id, conversation_id, message_ids int[], status (reading|ready|confirmed|discarded),
                            ai_result jsonb, sales_order_id, created_by, timestamps
```

Media is downloaded once, by a job, into the business's own file store (Part A). It is never hot-linked to the provider, because provider media links expire.

### B4. Inbox (`/whatsapp`)

The layout follows the UI refresh decisions: blue/white, compact, an Actions panel.

- **Chat list:**
  - Filters: All, Unread, Needs reply, Mine, Unassigned, Orders, Done.
  - Search by name or number. Each chat shows a 24 h window badge.
- **Thread:**
  - text;
  - images (lightbox);
  - **voice notes** (player plus transcript once AI is on);
  - documents, location, buttons/list replies, delivery ticks;
  - "replied from the WhatsApp Business app" (echo).
- **Reply:**
  - text, emoji, attach a photo or PDF, quick replies;
  - **send a bill / statement / product**;
  - after 24 h, only an approved template, with a "paid message" note.
- **Side panel:**
  - the matched contact (or "Add as customer"), balance, last bills, open orders;
  - **Make order** (B7).
- **Assign and done:** assign to me or to someone else (unlike both references), Mark done, and "Hand back to bot".
- **Live updates:**
  - A Supabase Realtime broadcast ping (`lib/live.ts`, new kind `"whatsapp"`), then refetch.
  - Polling every 20 s as a fallback.
  - Better than the references, which only poll.
- **Unread badge** in the top bar and sidebar.

**Permissions** (`whatsapp.*`, switched off with the module):

| Key | Meaning |
|---|---|
| `whatsapp.inbox.view` | See chats assigned to them, or unassigned in their branches |
| `whatsapp.inbox.view_all` | See every chat in the business |
| `whatsapp.reply` | Reply inside the 24 h window |
| `whatsapp.send_template` | Send templates (paid) |
| `whatsapp.assign` | Assign chats to others |
| `whatsapp.orders` | Make an order from a chat (AI read, then a draft sales order) |
| `whatsapp.automations` | Set automatic messages |
| `whatsapp.bot` | Set the bot / flows |
| `whatsapp.templates` | Sync / create templates |

The provider connection itself is **Super admin only**. The business sees "Connected: +91 … via Quikpair".

### B5. Automatic messages (automations)

These are events on records. Each one is queued inside the record's transaction, with the idempotency key `business + record + event`, as `services/whatsapp.ts` does today.

| Event | Sends |
|---|---|
| Bill made (sale finalised) | Bill PDF + public link `/i/<id>` |
| Payment received | Receipt (amount, balance) |
| Sales order confirmed / ready / out for delivery / delivered | Order status (+ the rider's tracking link where there is one, docs/28) |
| Balance reminder (schedule: every N days while there is a balance over X) | Statement link `/s/<token>` |
| Repair / rental / feedback events | As today, moved here |

For each event:

- on/off;
- **inside the 24 h window**: send a free message with the PDF, or always use the template;
- **outside the window**: the approved template mapped to the event (with a document header for the PDF);
- delay;
- conditions: only customers with a number, only some branches, amount above X.

The bill page gets a "Sent on WhatsApp ✓✓" status. It replaces the wa.me share when the event is on.

### B6. Bot and flows (two steps)

1. **Menu bot (first).** This copies the Quikpair `SelfService` idea:
   - welcome and menu buttons:
     - Place an order;
     - My balance;
     - Last bill;
     - Statement;
     - Opening hours;
     - Talk to staff;
   - keywords;
   - opening hours and an out-of-hours reply;
   - handoff keywords (`staff`, `help`), with a pause while staff are replying;
   - STOP sets opt-out.
   - "Place an order" asks the customer to send the list (text, photo of the list, or voice), then hands the chat to the order desk (B7).
2. **Flow builder (later).** Simple steps in a list, not a canvas:
   - send a message;
   - buttons or list;
   - ask a question and save the answer;
   - pick a product from the catalogue (WhatsApp list or Meta catalogue);
   - condition;
   - make an order;
   - hand to staff;
   - wait.
   - Triggers: keyword, first message, menu choice, event.
   - WhatsApp Flows (Meta forms) can come after that, using Quikpair's `POST /flows`.

### B7. Order from chat with the connected assistant → sales order → bill

The supermarket case: a customer sends "2 kg onion, 1 Aashirvaad atta 5 kg, 6 eggs", a photo of a handwritten list, or a voice note.

There is **no AI inside the app** (decided 2026-11-28). The reading is done by the assistant the staff member has connected: Claude, ChatGPT and others through the AI connector (docs/26). The assistant works as that user, with that user's permissions. The app adds the tools, and a review step on the chat.

**New MCP tools** (action catalogue, docs/26). Each one checks the `whatsapp.*` permission and the module.

| Tool | Does |
|---|---|
| `list_whatsapp_chats` | Chats with filters (unread, needs reply, orders, since). Only chats the user may see. |
| `read_whatsapp_chat` | Messages of one chat. Photos are returned as **image content** (fetched from the business's store), so the assistant reads handwritten lists. Voice notes come as a short-lived link plus "transcript: none" until transcription exists. |
| `search_products` | Already exists: names, aliases, barcodes, units, stock, price. |
| `create_whatsapp_order_draft` | `{conversation_id, message_ids, customer?, lines:[{product_id, qty, unit, note}], unmatched:[{asked_text, note}], delivery?, promised_at?}` → makes a **draft sales order** (`source = whatsapp`), linked to the chat. It never confirms. |
| `send_whatsapp_reply` | Text inside the 24 h window, e.g. the order summary or a question about an unclear item. Each send is confirmed first, per the docs/26 confirm-before-write rule. |

Flow:

1. Staff ask their assistant something like "make orders from today's WhatsApp chats".
   - The assistant reads the chats, matches products and creates **drafts**.
   - The server instructions (docs/26 "common jobs") describe this job.
2. **Review:** the chat's side panel shows "Draft order by <user>'s assistant".
   - Lines show price and stock. Unmatched items are highlighted.
   - Staff edit lines with the POS product picker and **Confirm**.
   - Confirm makes a confirmed sales order, with the usual reservation, kitchen and delivery behaviour (modules/sales-orders.md).
3. Optional: reply to the customer with the summary and total, with buttons (Confirm / Change).
4. **Bill:** the normal sales order to invoice flow. The **Bill made** automation sends the PDF to the same chat.

Rules:

- A draft needs a person with `whatsapp.orders` (or `sales_order.confirm`) to confirm it. The assistant cannot confirm or bill.
- Every tool call shows in Settings › AI assistants › activity, and in the chat: "read by <user>'s assistant".
- **Later, if wanted:** an in-app reader (a platform AI key, a "Make order" button, transcription of voice notes) can be added on top of the same draft step.

### B9. W1 server side as built (2026-11-28)

- **Module:** `whatsapp` in `lib/modules/registry.ts` with `adminOnly: true`. Settings › Modules keeps its stored value whatever the form sends (`saveModules`); Super admin switches it (`adminSetWhatsappModule`), and connecting a number switches it on. If the plan leaves it out, it is added to the business's module overrides.
- **Permissions:** the nine `whatsapp.*` keys of §B4 are in `auth/permissions.ts`. They are off while the module is off.
- **Tables** (migration `0059_whatsapp`):
  - `wa_channels` (control, CONTROL_ONLY in tenant-move);
  - `wa_conversations`, `wa_messages` (the business's database).
  - All three are left out of PC sync (`LOCAL_TABLES` and `drizzle/custom/0004_sync.sql`): the desktop reads chats online.
  - Templates, automations, bot and order drafts come with W2–W4.
- **Drivers:** `lib/whatsapp/drivers/quikpair.ts` and `meta.ts` behind `WaDriver` (`lib/whatsapp/types.ts`).
  - Quikpair registers its webhook itself and its `whsec_` secret is sealed. A reconnect replaces an endpoint left at the same URL.
  - Meta: Super admin pastes the callback URL and verify token into the Meta app. The app secret checks `X-Hub-Signature-256`. `smb_message_echoes` are read as "from the phone".
- **Webhook:** `/api/whatsapp/hook/<public id>` (skipped by the auth proxy). GET is Meta's check; POST checks the signature, then `ingestEvents` runs inside `withBusiness()`.
  - Repeats are ignored: each message is unique on its provider id and wamid.
  - A status never goes backwards: a late "delivered" doesn't undo "read".
  - A customer is matched by `+<wa_id>` on mobile or second number.
- **Media:** the `whatsapp_media` job copies each file into the business's store at `<bid>/whatsapp/<chat>/<message>.<ext>` (attachments bucket, 25 MB at most). Files are served by `/api/whatsapp/media/<id>`, with the inbox permission.
- **Inbox** (`services/whatsapp-inbox.ts`, actions in `whatsapp-actions.ts`):
  - list with filters and search;
  - open a chat (marks it read and sends blue ticks);
  - reply inside the 24-hour window; templates need `whatsapp.send_template`;
  - assign (others need `whatsapp.assign`), done, unread count.
  - `inbox.view` sees chats assigned to the user or to nobody; `view_all` sees every chat.
  - Live ping: `notifyWhatsapp()`, a `"whatsapp"` topic per business.
- **Super admin:** `services/whatsapp-admin.ts`: view (no secrets), Test, Connect, Disconnect (removes the Quikpair webhook and drops the keys; the chats stay), and `whatsappOverview()` for Super admin › WhatsApp.
- **Tests:** `tests/whatsapp-drivers.test.ts` and `tests/whatsapp-inbox.test.ts`. The second runs from connecting to disconnecting against a fake Quikpair and a fake S3.
- **Screens** (mock-up `docs/mockups/whatsapp-inbox.html`, approved 2026-11-28):
  - **Inbox** `/whatsapp` (`components/whatsapp/Inbox.tsx`): chats with filter chips and their counts, search by name or number, the 24-hour window left on each chat; the open chat with photos, voice, video and documents from the store, ticks, "From the phone", the sender's name and day dividers; reply box (Enter sends, Shift+Enter new line), **📎 Photo / PDF** (JPEG/PNG up to 5 MB, PDF up to 16 MB, kept in the store at `<bid>/whatsapp/<chat>/out-…` and sent by a one-day signed link); after 24 hours a "Send a template" note (the button comes with W2); Take / Assign ▾ / Done. Side panel: the customer or supplier with balance (`balanceSql`, as on the statement) and last 5 bills, **Add as customer** (name + the chat's number → `createContact`, then the chat is linked), greyed "Order from this chat" (W3). The URL keeps `?f=`, `?q=`, `?c=`; the live topic refreshes the list and the open chat.
  - **Menu:** a "WhatsApp" entry (one-item group → a top tab) with the unread count (`components/whatsapp/UnreadBadge.tsx`, one provider in the app layout, the same live topic; the inbox nudges it when a chat is read).
  - **Super admin:** the business's **WhatsApp** tab (`components/admin/WhatsappTab.tsx`: module switch, number, webhook, Test / Change keys / Disconnect, Meta paste step, this month) and **Super admin › WhatsApp** (every number, filters All / Quikpair / Meta / Problems).
  - **Settings › Modules:** the WhatsApp row is greyed with "Switched on by your provider" / "Ask your provider".
- **Services added with the screens:** `chatSide`, `linkChatContact`, `sendFileToChat`, `inboxCounts`; `readChat` also returns the senders' first names.
- **Not checked in the browser yet:** the live database needs migrations 0058 and 0059 and `pnpm db:seed` (the `whatsapp.*` keys) first.

### B8. Super admin screens

- **Business › WhatsApp tab:**
  - connect or disconnect a number (provider form, Test, webhook status, last event received);
  - templates synced;
  - this month's messages, paid templates and AI reads.
- **Super admin › WhatsApp** (new menu entry): every connected number, status, webhook failures, usage per business.
- **Super admin › Integrations** keeps the platform-wide WhatsApp: the store sign-in code, sent from the shared Quikpair or Meta number.

---

## Build order

| Phase | What | Roughly |
|---|---|---|
| **S1** | Part A: Storage & backup tab, backup targets, second copy, encryption, schedule, test restore | small |
| **W1** | Module + permissions, `wa_channels`, driver interface + **Quikpair** + **Meta** drivers, webhook route, conversations/messages, media download to store, inbox (text, images, voice playback, documents), assign / done, live ping | large |
| **W2** | Automations: bill PDF, receipt, order status, balance reminder; move Settings › Messaging events; template sync + mapping | medium |
| **W3** | MCP tools for chats + `create_whatsapp_order_draft`, draft review panel on the chat → sales order → bill | medium |
| **W4** | Menu bot, opt-out, opening hours; then **MSG91 / Infobip** drivers (Gupshup if asked) | medium |
| **W5** | Flow builder, WhatsApp Flows forms, broadcasts (if wanted) | medium |

Tests per phase:

- driver contract tests (stubbed `fetch`);
- webhook signature + routing to the right business database;
- idempotent automation;
- MCP draft → sales order, including the permission refusals.

## Open questions

1. Speech-to-text for voice notes (Malayalam / Hindi / English): decided later. Until then voice is played back only.
2. Broadcasts / campaigns: wanted? Neither reference has them. Meta charges for marketing templates.
3. A third provider later: Gupshup or Interakt, if a customer needs it.
