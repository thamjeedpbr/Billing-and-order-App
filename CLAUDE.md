# Billing & Order App — working notes for Claude Code

Next.js (App Router), served from the **VPS** (`deploy/vps`, Node standalone build; Cloudflare Workers / Vercel are no longer deployed to), **Supabase** Postgres/Auth/Realtime, **Drizzle** ORM, Tailwind. Plan and specs live in `docs/` — read `docs/README.md` and `docs/00-feature-overview.md` first; module behaviour is in `docs/modules/*.md`, DB in `docs/03-database-schema.md`, rules in `docs/06-business-rules.md`.

## Conventions
- All writes go through `src/lib/services/*` inside a DB transaction; server actions are thin wrappers built with `action()` in `src/lib/actions.ts` (Zod parse → `requirePermission` → service). Never throw to the client; return `ActionResult`.
- Permissions: keys are registered in `src/lib/auth/permissions.ts` (`module.action`) and seeded by `pnpm db:seed`. Every action references a registered key. Module gate: optional modules must be enabled in `businesses.enabled_modules`.
- Tenant scoping: every tenant table has `business_id`; every query filters by it. The Worker uses the service role (no RLS); RLS exists for tablets/agents.
- Money/qty: `numeric(18,4)` in Postgres; use `decimal.js` on the server, never JS floats for arithmetic.
- Documents (`documents` + `document_lines`) are the one commercial table; stock is an append-only ledger with FIFO layers (docs/03 §5–6).
- Document numbers: `nextNumber()` inside the same transaction (row lock). Never compute numbers in JS.
- Background work: `enqueue()` → `jobs` table; light jobs run from the VPS `billing-cron.timer` (deploy/vps; the Cloudflare cron Worker's schedule is off), heavy in the Supabase Edge Function (docs/12).
- Staff-facing words on the POS: Send, Bill, Cancel, Park. Never "document", "invoice type", "sales order" on the tablet.
- User-facing service errors: `throw new AppError(message, field?)` (`src/lib/errors.ts`) — the `action()` wrapper maps it to a field error / CONFLICT; anything else becomes "Something went wrong".
- Stock moves only via `src/lib/services/stock.ts` (`receiveStock` / `issueStock` / `reverseDocumentStock`) inside the document's transaction; never update `stock_levels`/`stock_layers` directly.
- Workers runtime: `getDb()` is per request (sockets can't cross requests). Never cache a DB client or any I/O object at module scope.
- Lists: server-render page 1, then `InfiniteTable` + a `*Page` server action in `list-actions.ts`; filters/sort live in the URL (`lib/list-params.ts`). Stream KPIs/grid with `<Suspense>` so the header shows immediately.
- Screens: lists = `PageHeader` + `Toolbar` + grid; create/edit = `EditorLayout` (side panel + footer Save); detail = `RecordHeader`; short forms = `Modal`. Hotkeys: F2 new, F3 search, Ctrl+S save, Esc cancel; POS adds F4/F6/F9.
- Phones: input with `components/phone/PhoneInput`, show with `PhoneText` / `showPhone`, validate server-side with `normalizePhone(v, businessCountry(business))` (docs/06 §17). Never assume +91.
- Dates: `fmtDate`/`fmtDateTime`/`fmtTime` print in the business's time zone; in client components pass `useTimeZone()` (`fmtDate(x, tz)`); raw `toLocale*` calls need `timeZone` (docs/06 §18).
- Printable/public pages live under `src/app/(print)` (no app chrome); `/s/[token]` is public and skipped by the auth proxy. Staff pages there use `pageSession()` (`lib/auth/page-session.ts`), never `requireSession` / `requirePermission`: signed out, it opens the login page and comes back.
- Print templates (docs/33): one route `/print/doc/<slug>/<id>`, built-ins in `src/components/print/templates/index.ts`, company choices in Settings › Print templates. To add a new template follow docs/34 and record it there.
- Status of what is built: `docs/17-implementation-status.md` — update it in the same commit as a phase milestone.

## Commands
`pnpm dev` · `pnpm typecheck` · `pnpm test` · `pnpm build` (OpenNext bundle; `build:next` = plain Next build) · `pnpm db:generate` / `db:migrate` / `db:seed` / `db:seed:users` (demo logins) · `pnpm cf:preview` (Workers runtime) · deploy: a `web-v*` / `v*` tag on main → ci.yml → database updates + VPS

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
