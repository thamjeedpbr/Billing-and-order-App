# 26 — AI connector (MCP)

A remote MCP server that lets Claude, ChatGPT, Gemini, Cursor and other AI apps work inside the app **as one signed-in user, with exactly that user's permissions** — never more, usually less. Optional module `ai` ("AI assistants"); permissions `ai.connect` (connect your own account — every default role has it, so anyone can connect their own login and sees and disconnects only their own) and `ai.manage` (see and disconnect everyone's in the business — Admin only by default). Signing someone out of the website (Settings › Users › Sign out, `user.sign_out`) leaves their assistants connected; disconnect those here.

**The one rule:** no second API for the AI. Every tool runs the app's own server functions — the list actions the screens page through, the services the pages call, the report engine — as the connected user, so scoping, own-vs-all rules and validation are the screens' own. The app has no REST routes, so the blueprint's `METHOD path` allow-list is an **action catalog** here.

## Slices

| Slice | What | Status |
|---|---|---|
| 1 | Tables, module, user binding, catalog + gate, read tools, `/mcp`, personal tokens, Settings › AI assistants | **done** |
| 2 | OAuth 2.1: discovery, dynamic client registration, PKCE S256, consent page, token + refresh rotation with replay revocation, revoke | **done** |
| 3 | Write actions in the catalog (each `action()`'s own Zod schema), confirm-before-write "common jobs" in the server instructions | **done** |
| 4 | Settings › AI assistants (setup steps per app, Mine / Everyone, activity, make read only), Super admin › AI assistants (overview, Disconnect all, Block an app) | **done** |
| 5 | Prune job (audit > 90 days, expired codes, unused clients), the blueprint's remaining tests, the gaps found against Quikpair's connector | **done** |
| 6 | Changes as filled-in forms (`review_change`), `how_to` guides, bulk prices and the actions that were missing | **done** (not yet tried inside the real ChatGPT and Claude) |

## How a request runs

1. `POST /mcp` (`src/app/mcp/route.ts`) with `Authorization: Bearer <token>`. No token / unknown / expired / revoked → **401** with `WWW-Authenticate: Bearer … resource_metadata="<APP_URL>/.well-known/oauth-protected-resource/mcp"` so clients start OAuth. `GET`/`DELETE` → 405. Rate limit per IP and per connection (in-isolate `allow()`; put a Cloudflare rule on `/mcp` for a hard limit).
2. The token (`bo_mca_…` from sign-in, or a personal `bo_pat_…`) is looked up by its SHA-256 in **`ai_connections` in the control database** (before any business database is chosen — the same reason as `login_directory`).
3. The request runs inside `withPrincipal()` (`lib/auth/session.ts`): `currentAuthUserId()` returns the connection's login, "Log in as" is off. So `getSession()`, `can()`, plan read-only mode, modules and the per-business database routing are the browser's own code. The session must be the same user and business and hold `ai.connect` (off with the module) — super admins are never served.
4. `lib/mcp/protocol.ts` — JSON-RPC 2.0, stateless, plain JSON; batches ≤ 20; notifications → 202; `initialize` negotiates 2024-11-05 … 2025-11-25 and returns the server instructions (`lib/mcp/instructions.ts`).
5. A tool (`lib/mcp/tools.ts`) checks its arguments, then the **gate** (`lib/mcp/catalog.ts`: module → connection read/write → permission, any of), then runs the app's function. Results over 60,000 characters are cut with a hint to narrow the query. Errors are text the model can act on ("Your role lacks … an admin can grant it in Settings › Roles").
6. One **`ai_tool_calls`** row per tool call (tool, target, error flag, short reason, duration — never bodies) and the connection's call count; last-used moves at most once a minute.

## Tools

| Tool | What |
|---|---|
| `get_current_user` | user, roles, business, currency, time zone, today there, locations, connection access, effective permissions |
| `search` | customers, suppliers, products, sales, purchases, expenses, orders, repair jobs, rentals, used phones — through the catalog's list entries; ids like `sale:12` |
| `fetch` | one record by id through the screen's own `get*` service, with its app URL |
| `run_report` | every report with a runner (generic engine + repair, rental, used phones), `period` named (today … last_365_days, this_fy, last_fy; weeks start Monday) or start/end dates, normalised in `lib/mcp/periods.ts`; the reply states the dates |
| one tool per catalog action | `sales_list`, `contacts_ledger`, `options_list` (the ids a change needs) …, and on Read & write connections the changes below (`sales_create` …). The tool name is the entry's name with `.` → `_`; its input schema is JSON Schema generated from the entry's Zod schema (hidden fields dropped), plus `confirmed` / `repeat` on changes; reads are marked `readOnlyHint`, changes `destructiveHint`. tools/list shows only the entries this user and connection pass the gate for. Lists page 30 rows (`page`, `next_page`); `contacts_ledger` pages the same way from the latest entry back, with the period's opening / closing / debit / credit and the contact as `{ id, name, side }`. Audit rows keep `tool = 'call_action'` with the entry's name as `target` (the activity feed and change counts read that) |

**Hidden fields.** Several read services leave field-level hiding to the page. `lib/mcp/redact.ts` drops cost / profit / buy price / seller fields unless the role may see them, and lock codes, tokens (a contact's or a rental's share-link token), hashes and the number on an ID proof always — on `fetch` and on every list and ledger a read tool returns (`tools.ts`). A used phone's purchase bill loses its seller (`meta.usedDevice`, the supplier) without `used_devices.view_seller`. Timestamps go out in the business's time with its offset (`protocol.ts` `localIso`), so a bill's day is the business's day. `run_report` lists and runs only the reports of the business's tax system and country, as the Reports screen does. On a view-only plan the assistant stays connected and can only read (`ai.connect` is kept by `keepWhenReadOnly`).

**One change, once.** Before a confirmed change runs, its (connection, input hash) is claimed in `ai_write_claims` (migration 0052; one insert, so one caller wins). The audit row the repeat check reads is only written after the reply, so without the claim a client's time-out and its retry, arriving together, made two bills. A failed change gives its claim up; a claim lapses after the 10-minute window; `repeat: true` takes it on purpose; the daily `ai_prune` sweeps old ones. A database that doesn't have the table yet doesn't block changes.

**Limits.** Claude, ChatGPT … call for all their users from a few shared addresses, so the per-address limits are flood guards only (`/mcp` 1200 a minute, 60 a minute for calls with a bad token; `/oauth/register` 200 an hour; `/oauth/token` 300 a minute); each assistant keeps its own 120 a minute. A 429 from `/mcp` carries `Retry-After: 60`.

**Known gaps (review of 2026-11-25).** `MCP-Protocol-Version` is not checked (a client that sends a newer version on `initialize` would be turned away before the version is agreed) and neither is `Origin` (every call needs a bearer token). `fetch` answers with `record`, not the `text` field ChatGPT's connector guide describes. `contact.set_credit_limit`, `contact.set_opening_balance` and `product.edit_prices` are registered but no service checks them — the plain update permission is enough, in the browser too; enforcing them changes what existing roles can do, so it waits for a decision.

**Never offered:** anything behind a permission marked `dangerous` (a test checks), users and roles, settings, platform, print / labels / import / export, attachments, share links and token rotation, phone lock codes, seller ID proofs and KYC registers, sync and conflict tools, POS / KDS counter flows, the activity log.

## Changes (slice 3)

Read & write connections get the write entries in `lib/mcp/writes.ts`, each as its own tool (`sales.create` → `sales_create`). Each is **one of the app's own actions, offered with that action's own Zod schema and permission** — `action()` records them (`actionMeta` in `lib/actions.ts`, a WeakMap, no behaviour change), so nothing is copied and a schema change reaches assistants by itself. The action runs as the user: validation, permission, location access, credit limits, stock rules, numbering and the document transaction are the screen's own; errors come back as fields to fix.

| Area | Actions |
|---|---|
| Customers & suppliers | `contacts.create`, `contacts.update` |
| Products | `products.create`, `products.update`, `products.set_prices` |
| Sales | `sales.create` (always a non-POS invoice, draft or final), `sales.add_payment`, `sales.return` |
| Purchases | `purchases.create`, `purchases.receive`, `purchases.add_payment`, `purchases.return` |
| Money | `payments.receive`, `payments.pay` (settle a contact, in / out), `payments.refund`, `payments.voucher`, `wallet.top_up` |
| Expenses | `expenses.create`, `expenses.update`, `expenses.pay` |
| Stock | `stock.adjust`, `stock.transfer`, `stock.transfer_send`, `stock.transfer_receive` |
| Orders | `sales_orders.create`, `sales_orders.confirm` |
| Repairs | `repairs.create`, `.update`, `.set_status`, `.assign`, `.transfer`, `.add_part`, `.take_advance`, `.approve_estimate`, `.deliver` |
| Repair prices | `repair_prices.set` (prices of models and default charges), `.set_issue` (add or change an issue); read with `repair_prices.list` |
| Rentals | `rentals.create`, `.confirm`, `.hand_over`, `.extend`, `.take_back`, `.settle` (+ read-only `rentals.quote`, `.extend_preview`, `.take_back_preview`) |
| Used phones | `used_devices.buy`, `.update`, `.pay_seller` |
| Staff & HR | `leave.book`, `leave.decide` (`hrm.attendance.manage`), `leave.ask`, `leave.take_back` (`hrm.self`, their own only), `reminders.add` (`hrm.manage`). Reads: `staff.list`, `staff.alerts`, `leave.requests`, `leave.balances`, `attendance.summary`, `payroll.runs`, `my_hr.read`. Never payroll approve / pay, settlements or pay changes. |

**Guards on every action tool (`runAction` in tools.ts):**
- **Read & write only** — the gate refuses writes on a read-only connection.
- **`confirmed: true`** is required; without it nothing runs and the model is told to show the change with `review_change` first (slice 6). The server instructions say the same, with a "common jobs" section (`lib/mcp/instructions.ts`) on Read & write connections.
- **No repeats:** the input's SHA-256 is kept on the audit row (`ai_tool_calls.input_hash`, with `result` = what it made, e.g. `sale:40`); exactly the same successful change on the same connection within 10 minutes is refused unless `repeat: true`.
- **Narrowed input:** `hide` drops fields the screens set themselves (POS / kitchen / idempotency / server-only fields of a bill, phone lock codes on repair jobs) and `fixed` pins some (`subType: "invoice"`, `direction`).
- **Patch updates:** contact, product, expense and used-phone updates replace the whole record in the app (a missing flag means "off"). Their entries take only the fields to change: the stored record is read through the screen's own getter, the change laid over it, and the full record goes through the action. Product variations are matched by id and never removed here.

**Not offered on purpose:** cancel / delete / merge / revert (dangerous permissions), editing a bill or a purchase after saving (full-replace with lines — in the app), purchase status changes, POS and kitchen counter flows, opening / closing a register, WhatsApp sends, attachments and ID-proof photos, phone lock codes.

## Adding something assistants should use

- **A list or read:** add a `CatalogEntry` in `lib/mcp/catalog.ts` that calls the existing page action / service, with its permission(s), module and a Zod input. Run `pnpm test tests/mcp.test.ts`.
- **A write:** add a `write({ name, fn, description })` to `lib/mcp/writes.ts` with the `action()` itself — its schema and permission come along. Hide server-only fields; if its update replaces the whole record, use `patch()` with the screen's getter. Never an action behind a `dangerous` permission (the test fails). Add a case to `tests/mcp-writes.test.ts`.
- **A report:** nothing to do — every `REPORTS` entry with a runner is offered automatically.
- A new route or action is invisible to assistants until it is in the catalog (deny by default).

## Signing in (OAuth 2.1, slice 2)

An AI app is given only `<APP_URL>/mcp`. Everything else it discovers:

1. `POST /mcp` without a token → 401 naming `/.well-known/oauth-protected-resource/mcp` (RFC 9728) → `authorization_servers: [APP_URL]` → `/.well-known/oauth-authorization-server` (RFC 8414; also served under `/mcp`). Both CORS-open, cached an hour.
2. **`POST /oauth/register`** (RFC 7591, 20/hour per IP) → `oauth_clients` (`bo_cli_…`; confidential clients also get a `bo_cls_…` secret, stored hashed). Return addresses: https, http only on loopback, or an app scheme (`cursor://…`); no fragments or passwords.
3. **`GET /oauth/authorize`** checks the client and its **exact** `redirect_uri` (a loopback address may change port, RFC 8252) — until then errors are a page here, never a redirect. Then `response_type=code`, **PKCE S256 only**, `resource` = `<APP_URL>/mcp`; errors go back to the app with `state` and `iss`. It sends the browser to **`/ai/connect?t=<ticket>`** — the checked request, HMAC-signed, 30 minutes.
4. **Consent page** (`app/(auth)/ai/connect`): sign in first if needed (`/login?next=…`). It names the app — a name claiming Claude / ChatGPT / Gemini / Cursor / … from an address that isn't theirs shows as **"Unverified app (host)"** with a warning — the user and business it will act as, and Read only / Read & write. `scope=read` disables write. Refused (`lib/mcp/consent.ts`, checked again on submit): platform admins, "Log in as", module off, no `ai.connect`.
5. Allow → `decideConsent` (`lib/services/oauth-consent.ts`) re-checks everything and issues a one-use **code** (`bo_mcc_…`, 10 min, hashed in `oauth_codes`) back to the app; Don't allow → `access_denied`.
6. **`POST /oauth/token`** (60/min per IP, no-store): `authorization_code` checks client, expiry, the same `redirect_uri`, the PKCE verifier and resource, then creates an `oauth` row in `ai_connections`: access token `bo_mca_…` (1 hour) + refresh `bo_mcr_…` (90 days, sliding). A code presented twice revokes what it was exchanged for.
7. `refresh_token` **rotates** the pair. The previous refresh token works again for 60 s (a lost answer); after that, seeing it means it was copied — **the connection is revoked**. A conditional update stops two refreshes both winning.
8. **`POST /oauth/revoke`** (RFC 7009) closes the connection for any of its tokens; unknown tokens → 200. Disconnect in Settings does the same.

Every `/mcp` call still checks the user, business, module and `ai.connect` — revoking a role's permission cuts off its apps at once, without touching tokens. Code: `lib/mcp/oauth.ts` (server), `lib/mcp/oauth-rules.ts` (pure rules), `lib/mcp/metadata.ts`, `lib/mcp/url.ts`, `app/oauth/*`, `app/.well-known/*`. Tests: `tests/mcp.test.ts` (rules), `tests/mcp-oauth.test.ts` (the whole flow through the routes).

## Connecting

**Claude, ChatGPT, Gemini, Cursor…:** add a custom connector with `<APP_URL>/mcp`; the app opens the sign-in page above. Settings › AI assistants (`/settings/ai`, website only) shows that address and makes **personal tokens** for apps that can't sign in (`bo_pat_…`, shown once, read only or read & write, 30/90/365 days or never). Claude Code:

```bash
claude mcp add --transport http billing https://<your-host>/mcp          # then /mcp → sign in
claude mcp add --transport http billing https://<your-host>/mcp --header "Authorization: Bearer <token>"
```

Tokens can't be made while a super admin is using "Log in as". A user can disconnect their own; `ai.manage` can disconnect anyone's in the business.

## Screens (slice 4)

Mock-up: `docs/mockups/ai-assistants.html`.

- **Settings › AI assistants** (`/settings/ai`, `ai.connect`): the connector address with Copy; one button per AI app (Claude, ChatGPT, Claude Code, Cursor, VS Code, Other apps) showing 3–4 steps, copyable commands / `mcp.json` and a "Good to know" note (`AiConnectCard`). Below, the assistants: **Mine**, and **Everyone** with `ai.manage` — who it works as, Read & write / Read only, last used, calls and changes in 30 days, until when. Row actions: **Activity**, **Make read only** (down only — going back up means signing in again or a new token; an admin can't give someone's assistant more), **Disconnect** (an admin closing someone else's records "Disconnected by an admin"). Personal tokens are folded into one line at the bottom.
- **Activity** (`?activity=<id>`, side panel, `aiConnectionActivity`): works as, how and when it connected, last used and the IP (masked to two parts), 30-day totals; then the last 100 calls in plain words (`lib/mcp/activity.ts`, pure) — *Made a bill INV-26-0142* (linked), *Looked up a product*, *Ran the report Profit & loss* — with Done / ok / Refused / Waited. Waited = the assistant called a change without `confirmed: true`, so nothing ran; it is not counted as refused. Filters: All, Changes, Refused. Only what a call reached is stored, never what was asked or answered.
- **Super admin › AI assistants** (`/admin/ai`, `lib/services/ai-admin.ts`, control database only): KPIs (businesses using it of those with the module on; connected assistants and how many can make changes; calls with the change on the 30 days before; changes; refused; AI apps registered and how many unverified). **By business**: assistants, people, calls / changes / refused, last used, Open, **Disconnect all** (asks for a reason; `audit_logs` `ai_connection.disconnected_all`). **AI apps that signed in**: Verified (a known name from its own domain), On a computer (loopback), Other app, **Unverified** (a known name from somewhere else) — **Block** closes all its connections and makes it unknown to `/oauth/*` (`oauth_clients.blocked_at`, `findClient`); Unblock lets it sign in again. Both are logged (`oauth_client.blocked` / `unblocked`) and shown in Super admin › Activity.
- Why a connection was closed is kept in `ai_connections.revoked_reason` (an admin, a super admin's reason, a blocked app, a sign-in code or refresh token used twice, the app's own revoke) — migration `0042`.
- Settings also shows example questions and short answers (what it can see, whether it asks first, what is kept, how to stop it), Active / Expired / Disconnected, and "renews while in use" for signed-in apps. Without `ai.connect` the page says why (module off, or the role) instead of refusing. Personal tokens: 30 / 90 / 180 / 365 days or never.
- One-click **Add to Cursor** (`cursor://anysphere.cursor-deeplink/mcp/install?…`) and **Add to VS Code** (`vscode:mcp/install?…`), links to Claude's connectors and ChatGPT's plugins, and a Gemini CLI tab. ChatGPT's steps follow its Plugins screen (Add custom MCP server, OAuth).
- Super admin › AI assistants › **Connections**: every connection across businesses — Active / Expired / Disconnected, access, kind, a search (business, assistant, token start), 50 a page, its activity in a side panel, and Disconnect with a reason (`ai_connection.disconnected`, logged); calls and errors in the last 24 hours; the connector address.
- The consent page always says where it sends you back to, and has "Not you? Use another account" (`/logout?next=` → sign-in → back to the same consent).
- Tests: `tests/mcp-activity.test.ts`.

## AI button (top band)

Mock-up: `docs/mockups/ai-side-panel.html`. Code: `components/shell/AiAssistant.tsx`, `myWebChats` (`services/ai-connections.ts`), `WEB_CHATS` / `webChatFor` (`lib/mcp/oauth-rules.ts`), `desktop/src/ai-panel.ts`.

- A glinting **AI** button left of Actions, for users with `ai.connect` (module on), not while a super admin uses "Log in as". On the desktop app's own local server only when its data reaches the website (setup D, or a PC that syncs — `desktopReachesWebsite`): assistants connect to the website, so a PC that only keeps its data to itself (offline hub, no sync) has no button. There the menu lists every chat site (the connections are kept on the website), and Settings › AI assistants links to the website to connect one. Reduced-motion turns the glint off.
- A click lists the chat apps **this user** connected to **this business** (OAuth, not disconnected, not expired, app not blocked), one per app — only a verified app (its sign-in address is on the chat site's own domain) counts; a personal token or Claude Code / Cursor doesn't open a chat site. **None** → Settings › AI assistants. **One** → opens it. **Several** → a small menu, the one used last on this device on top (Enter opens it).
- **Desktop app (website mode):** the chat opens in the user's own browser (their default, e.g. Chrome) via `window.desktop.aiPanel.external` (the five start addresses only, checked in the app). The earlier in-app side panel (`desktop/src/ai-panel.ts`, own `persist:ai-chat` session) could not keep the chat sites' sign-in (Google, email link, passkeys), so the page no longer uses it; the main-process code stays for older/newer apps but is unused. Works with already-released desktop apps (`external` shipped with the panel).
- **Web browser:** ChatGPT, Claude and Gemini refuse to be shown inside another site (frame-ancestors / X-Frame-Options), and their opener policy cuts the link to the window that opened them, so the chat opens in **its own window on the right half of the screen**; another click opens another window.
- **Plugin pre-selected:** no chat site takes that from a link, so the panel and a toast say to start the message with *@Quikpair ERP* (or turn it on under + › Apps / Connectors). No `?q=` prefill — ChatGPT may send it at once.
- Tests: `tests/mcp.test.ts` (`webChatFor`), `tests/mcp-oauth.test.ts` (the list: one per app, gone once revoked, refused without `ai.connect`).

## Slice 5 — prune job and hardening

- **`ai_prune`** (daily, `/api/cron`, the control database only — `lib/mcp/prune.ts`): deletes tool-call rows older than 90 days (`AUDIT_DAYS`) in chunks, sign-in codes that expired over a day ago, and AI apps registered over a week ago that never got a connection or a code. Blocked apps are kept so the block stays on record.
- A **refresh** is refused when the user may no longer use assistants (switched off, role without `ai.connect`, module or business off) — `/mcp` checks every call too, but a refused user no longer keeps renewing for 90 days.
- `/oauth/authorize` and `/oauth/revoke` are rate-limited (60 a minute per IP), like register and token.
- `state` may be up to 4096 characters (returned byte for byte). `redirect_uri` may be left out at authorize and token when the app registered exactly one.
- `/mcp` without a token answers 401 with no `error=` in `WWW-Authenticate` (RFC 6750 §3.1), only `resource_metadata`. A JSON-RPC response sent to the server is accepted with 202.
- Tools: `get_help` (the same guide as `instructions`, for apps that drop it); `search` says which record types the role couldn't search (`not_searched`), so "nothing found" isn't read as "doesn't exist"; `fetch` adds `metadata.type`; `serverInfo.websiteUrl`.
- **Open-redirect guard**: anyone can register an app, so an app that has never finished a sign-in (`oauth_clients.last_used_at` null) gets its authorize errors on our own page and a "Don't allow" ends on `/ai/connect?denied=1` — not a redirect to its address. Apps that have signed in get the redirects the spec asks for.
- Review fixes: redaction walks only plain records (Dates in fetched records and lists were coming out as `{}`); `used_devices.list` and `stock.batches` drop the buy price, seller and unit cost for roles the screens hide them from; the expense patch computes amounts with decimal.js.
- Kept as is on purpose: inside the 60-second grace window the previous refresh token still gets a new pair (a client that lost the answer recovers) rather than a 400.

## Slice 6 — forms, how-to and the missing actions

**A change is a form, not a paragraph.** The assistant collects what the person said and calls `review_change {action, input}` (Read & write connections only; it never saves). The reply carries the change as a form (`structuredContent.form`, `lib/mcp/review.ts`) and points to a page (`ui://billing/review-<hash>.html`, `lib/mcp/review-widget.ts`) which ChatGPT, Claude and other MCP Apps clients draw in the chat: names instead of ids, the shop's own lists, "Now: ₹100" beside a new price. The person corrects it and presses Save; the page then calls the action's own tool. An app that can't draw it gets the same thing as text and a yes in the chat works as before.

- The page is one self-contained file: no library, no request to anywhere, all values set as text (never HTML). It speaks MCP Apps 2026-01-26 over `postMessage`, with ChatGPT's `window.openai` as a fallback.
- `review_id` is signed, bound to the connection and the action, and lasts 60 minutes. One form saves once (`review:<id>` in `ai_write_claims`), whatever was corrected in it; a refused save frees it so it can be fixed. The same-input repeat check stays.
- Saving from the form is still an ordinary call of the action's tool, so permission, module, location, validation and audit are unchanged.
- A field name the action doesn't have is reported to the assistant instead of being dropped. A list over 500 rows is refused, not cut.
- `SHOW` / `MUST` / `TITLES` in `review.ts` choose each form's order, title and button. An action without an entry still gets a form from its schema.

**Bulk prices.** `prices.update` takes up to 500 changes, or a rule (search / category / brand, percent or amount, rounding). A rule can't be run directly: `review_change` turns it into the exact list first.

**How do I …?** `how_to {question}` (read-only connections too) answers from `lib/mcp/how-to.ts`: the screen's own steps, its link, a tutorial video if there is one, whether this person's role or the business's modules allow it, and whether the assistant can do it for them. Tests check every link, permission and tool; button names are checked by hand, so change the guide with the screen.

**Actions added:** price credit and debit notes, wallet withdrawal, journal entries, opening stock, adding serials, sending items to scales, delivering an order, marking kitchen items served, production batches from a recipe, van rounds (start, stop, end), loyalty adjustment, feedback follow-up, repair (change a line, discount, order parts, timer, whole batch), rental (take money, add item or add-on, bill so far), used devices (list for sale, add cost), attendance. **Reads added:** prices, recipes, production plans, parts to order, lanes, a trip, feedback, loyalty balance, journals.

**Recipes and profit (2027-01-02):** `recipes.create`, `recipes.update` (with the preparation instructions and the recipe's own kitchen slip switch), `recipes.list` by product, `products.profit`. The shop-wide print switch stays a setting, so it is changed in the app only. `makeWhenSold` on a recipe is its own switch for taking the ingredients out when it is sold; `recipes.list` says whether the shop has that on (`ingredients_out_when_sold`, changed only in the app), and `productions.list` takes `made` = `batches` or `sold`.

**Still not offered, on purpose:** what "Not offered on purpose" under Changes lists, plus commission payout.

**Fixed on the way:** `used_devices.update` offered the seller's ID-proof fields; many optional fields were described as required, so assistants asked for things nobody needs.

## Deploy notes

- Migrations `0039` (`ai_connections`, `ai_tool_calls`), `0040` (`oauth_clients`, `oauth_codes`) `0041` (`ai_tool_calls.input_hash` / `result`) and `0042` (`ai_connections.revoked_reason`, `oauth_clients.blocked_at` / `blocked_reason`) — control database only: moving a business to its own database leaves them where they are (`CONTROL_ONLY` in `tenant-move.ts`); all local-only for desktop sync: `LOCAL_TABLES` and `drizzle/custom/0004_sync.sql`); businesses with their own database are brought up by the usual tenant migration.
- `APP_URL` must be the exact public https address — it is the OAuth issuer and the resource URL, and a wrong one makes apps refuse to sign in.
- `proxy.ts` skips `/mcp`, `/.well-known/*` and `/oauth/*` (bearer auth, no Supabase cookie). The proxy / Cloudflare must pass those paths to the app.
- The ticket and the consent page use the app's signing secret (`sign()`); rotating it only expires sign-ins in progress.
- Smoke test: `GET /.well-known/oauth-authorization-server` shows `issuer` = APP_URL; `POST /mcp` with no token → 401 with `WWW-Authenticate`; then add the address in Claude (Settings › Connectors) and ask "who am I in Billing & Order?".
- After a release that adds or changes tools, refresh (ChatGPT) or reconnect (Claude) the connector: the apps keep the old tool list until then.

## Repair jobs to another branch — 2026-12-31
`repairs.transfer` (permission `repair.transfer`) runs the app's own transfer (modules/repair.md §Transfer to another branch) for up to 200 jobs. The form has a row per job: number, item, the branch it is at, and *Moves* or *Stays* with the reason, from the same check the move itself uses (`whyStays`). Leaving a row out leaves the job. The branches to choose from are in `options.list transfer_branches`: every active branch, also those the person doesn't work at. Repair time targets stay in Settings; the connector takes no files.

## Warranty claims — 2027-01-01
`repairs.claim_warranty` (permission `repair.reopen`) runs the app's own Claim warranty (modules/repair.md §Warranty): the date (today when left out), what is wrong, and either what was done on the spot or `newJob` to keep the item and make the linked warranty job. `fetch` on the job lists the earlier claims, and the Warranty claims report has the Claim history view. `how_to` has the steps. Removing a claim stays in the app.

## POS orders and the shop's day — 2027-01-01
- `how_to` has the steps for: taking an order and the money later, the order bill / QR / kitchen slip, the Weigh button, the POS sales list, opening the register before billing, and the time the day starts. Settings stay out of an assistant's reach: it explains, a person presses Save.
- `get_current_user` also returns `shop_day` and `day_starts_at`. `today`, `yesterday` and the other periods of `run_report` follow the shop's day; tax reports and the account book keep the calendar date.

## Correcting bills, the edit limit and the QR menu — 2027-01-01
`how_to` has the steps for: editing a sales bill, Edit bill on a delivered repair and on a billed rental, Fix on a wrong payment, the edit limit (company and role), setting up the QR menu, and sending an offer. All of it stays in the app: the assistant explains and gives the link, a person presses Save. A guide may name its `module` when the permission it needs belongs to another part (a rental's bill needs `sale.update`), so a module that is off is told first.
