# 26 — AI connector (MCP)

A remote MCP server that lets Claude, ChatGPT, Gemini, Cursor and other AI apps work inside the app **as one signed-in user, with exactly that user's permissions** — never more, usually less. Optional module `ai` ("AI assistants"); permissions `ai.connect` (connect your own account) and `ai.manage` (see and disconnect everyone's in the business).

**The one rule:** no second API for the AI. Every tool runs the app's own server functions — the list actions the screens page through, the services the pages call, the report engine — as the connected user, so scoping, own-vs-all rules and validation are the screens' own. The app has no REST routes, so the blueprint's `METHOD path` allow-list is an **action catalog** here.

## Slices

| Slice | What | Status |
|---|---|---|
| 1 | Tables, module, user binding, catalog + gate, read tools, `/mcp`, personal tokens, Settings › AI assistants | **done** |
| 2 | OAuth 2.1: discovery, dynamic client registration, PKCE S256, consent page, token + refresh rotation with replay revocation, revoke | next |
| 3 | Write actions in the catalog (each `action()`'s own Zod schema), confirm-before-write "common jobs" in the server instructions | |
| 4 | Admin view polish, super-admin overview across businesses, setup steps per client | |
| 5 | Prune job (audit > 90 days, expired codes, unused clients), the blueprint's remaining tests | |

## How a request runs

1. `POST /mcp` (`src/app/mcp/route.ts`) with `Authorization: Bearer <token>`. No token / unknown / expired / revoked → **401** with `WWW-Authenticate: Bearer … resource_metadata="<APP_URL>/.well-known/oauth-protected-resource/mcp"` so clients start OAuth (slice 2). `GET`/`DELETE` → 405. Rate limit per IP and per connection (in-isolate `allow()`; put a Cloudflare rule on `/mcp` for a hard limit).
2. The token's SHA-256 is looked up in **`ai_connections` in the control database** (before any business database is chosen — the same reason as `login_directory`).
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
| `list_actions` / `describe_action` / `call_action` | the catalog: filtered lists in slice 1, writes from slice 3; `describe_action` is JSON Schema generated from the entry's Zod schema |

**Hidden fields.** Several read services leave field-level hiding to the page. `lib/mcp/redact.ts` drops cost / profit / buy price / seller fields unless the role may see them, and lock codes, tokens and hashes always.

**Never offered:** anything behind a permission marked `dangerous` (a test checks), users and roles, settings, platform, print / labels / import / export, attachments, share links and token rotation, phone lock codes, seller ID proofs and KYC registers, sync and conflict tools, POS / KDS counter flows, the activity log.

## Adding something assistants should use

- **A list or read:** add a `CatalogEntry` in `lib/mcp/catalog.ts` that calls the existing page action / service, with its permission(s), module and a Zod input. Run `pnpm test tests/mcp.test.ts`.
- **A write (slice 3):** reuse the action's own schema; never a permission marked `dangerous`.
- **A report:** nothing to do — every `REPORTS` entry with a runner is offered automatically.
- A new route or action is invisible to assistants until it is in the catalog (deny by default).

## Connecting (slice 1)

Settings › AI assistants (`/settings/ai`, website only) shows the connector address `<APP_URL>/mcp` and makes **personal tokens** (`bo_pat_…`, shown once, read only or read & write, 30/90/365 days or never). Claude Code:

```bash
claude mcp add --transport http billing https://<your-host>/mcp --header "Authorization: Bearer <token>"
```

Tokens can't be made while a super admin is using "Log in as". A user can disconnect their own; `ai.manage` can disconnect anyone's in the business.

## Deploy notes

- Migration `0039` adds `ai_connections` and `ai_tool_calls` (local-only for desktop sync: `LOCAL_TABLES` and `drizzle/custom/0004_sync.sql`); businesses with their own database are brought up by the usual tenant migration.
- `APP_URL` must be the exact public https address (issuer / resource URLs in slice 2, record links now).
- `proxy.ts` skips `/mcp`, `/.well-known/*` and `/oauth/*` (bearer auth, no Supabase cookie). The proxy / Cloudflare must pass those paths to the app.
- Smoke test: `POST /mcp` with no token → 401 with `WWW-Authenticate`; then add the address with a token in Claude Code and run `get_current_user`.
