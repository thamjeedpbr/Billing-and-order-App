# 18 — Desktop app (Windows / Mac) and offline mode

Goal: an installable app for the shop counter. It keeps billing when the internet is down, and it syncs with the cloud so the owner still sees everything on the web.

## Phases

| Phase | What | Status |
|---|---|---|
| **B1** | Electron shell around the hosted app: installers, silent receipt printing, weighing scale, offline screen, auto-update | ✅ scaffolded (`desktop/`) |
| **B2** | Local server + local Postgres in the app; `APP_RUNTIME=desktop` adapters for db / auth / live / storage / cron; daily backup | not started |
| **B3** | Sync with the cloud (see the sync design below) | not started |
| **B4** | Hub mode (tablets on the shop LAN use the desktop as their server), print agent, offline banner + sync status in the app, two-device soak tests | not started |

## B1 — the shell (`desktop/`)

### Why B1 opens the hosted URL instead of running Next locally
A local Next server pointed at the cloud would need `DATABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` inside every installer. Anyone with a copy could read every tenant's data.

So in B1 the shell carries **no keys**. It opens `app.json → appUrl` (`DESKTOP_APP_URL` overrides it in development), and the hosted app handles login and data as usual.

In B2 the local server talks only to its **local** database. In B3, sync authenticates with a per-device token (the same SHA-256 pattern as `print.ts` `agentForKey`), never with server keys.

### What it adds over a browser tab
- **Silent printing.** The Printers menu picks a receipt printer (80 mm) and an A4 printer, saved in `config.json` in the user's app-data folder.
  - The web app calls `printPage(kind)` (`src/lib/desktop.ts`). In the desktop app that goes through `window.desktop.print`, straight to the chosen printer. In a browser it is `window.print()`.
  - Auto-print receipts (`/print/sales/[id]`) therefore print with no dialog.
- **Weighing scale.** Web Serial is granted to the app's own origin only. One port is picked automatically; with several, the app asks which.
- **Offline screen.** If the server can't be reached, `static/offline.html` appears and returns to the same page when the connection is back. Billing itself still needs the internet until B2.
- **Single window.** One instance at a time. External links open in the default browser, and nothing navigates the window off the app's origin.
- **Auto-update.** Published builds check `DESKTOP_UPDATE_URL` (`electron-builder.yml` → `publish`).
- **Security.** `contextIsolation` + `sandbox`, no Node in pages, and the preload exposes only `window.desktop`. Permissions are limited to serial, clipboard write and fullscreen, for the app's origin.

### Running and building
`desktop/` is its own package, so Electron is not installed by the web app's `pnpm install` or by its CI.

```bash
cd desktop && pnpm install --ignore-workspace
```
```bash
cd desktop && pnpm start
```
```bash
cd desktop && DESKTOP_APP_URL=http://localhost:3000 pnpm start
```

### Releasing
```bash
cd desktop && pnpm dist:mac
```
```bash
cd desktop && pnpm dist:win
```

- **Mac:** a universal `.dmg`, signed and notarized. It needs an Apple Developer ID in the environment: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
- **Windows:** an NSIS `.exe`. Sign it with `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`, or with Azure Trusted Signing. Unsigned builds work but show SmartScreen warnings.
- **Update feed:** upload `release/latest*.yml` and the installers to `DESKTOP_UPDATE_URL`.
- **Version:** bump it in `desktop/package.json`.

## B2 — local server and database
- **Server:** `next build` with `output: "standalone"` behind a `BUILD_TARGET=desktop` switch. The Cloudflare `build` stays as it is. Electron starts the server on `127.0.0.1:<random port>` and loads it.
- **Database:** real Postgres via `embedded-postgres`, with binaries per OS and data in app-data. The app relies on Postgres-only SQL: `FOR UPDATE` / `SKIP LOCKED`, plpgsql, triggers, jsonb, `numeric(18,4)`, identity columns. SQLite would mean a rewrite, and PGlite is single-connection.
  - Migrations and `drizzle/custom/*` run at start. A stub `authenticated` role lets the RLS files apply.
- **Adapters** (`APP_RUNTIME=desktop`):
  - `src/lib/db/client.ts`: a local pool.
  - `src/lib/auth/session.ts` + `src/proxy.ts`: a local session, signed with a per-install secret.
  - `src/lib/live.ts` / `live-client.ts`: an in-process event bus + SSE instead of Supabase Realtime broadcast.
  - `src/lib/files/storage.ts`: a local folder, plus an upload queue.
  - Cron: `runLightJobs()` every 5 minutes from the main process.
- **Backup:** daily `pg_dump` to a folder the owner picks.

## B3 — sync design
1. **Global ids.** A `uid` (ULID) column on every synced table, unique per business. Sync payloads refer to rows by `uid`, and each side maps it to its own integer id.
2. **Device registry.** A `devices` table: business, location, name, number prefix, last synced. The first run needs an online login; it registers the device and pulls a snapshot.
3. **Outbox.** Every write already runs in one service transaction. `recordChange(tx, table, uid, op)`, or a trigger per synced table, fills `sync_outbox`. `/api/sync/push` and `/api/sync/pull` take ordered batches with idempotency keys and a device token.
4. **Conflict rules.**
   - **Facts are append-only:** documents, lines, payments, allocations, journals, stock movements. They are created on one device and never conflict. Only the device or cloud that created a document (`origin_device_id`) can cancel or edit it; elsewhere it is read-only while offline.
   - **Master data** (products, prices, contacts, settings): last writer wins per field by `updated_at`, with a conflicts screen.
   - **Derived state is never synced:** `stock_levels`, `stock_layers`, `paid_total`, balances. Each side rebuilds them from the facts (stock ledger replay, `refreshPaid`), so the "stock only via stock.ts" rule holds.
5. **Numbers.** Each device has its own series, e.g. `INV-D2-0001`, using `nextNumber()`'s per-series lock. Each series stays consecutive, as GST requires.
6. **Stock offline.** A device may go negative while offline. After sync, the cloud replays FIFO for the items touched, and `stock_drift_check` flags anything left.
7. **Login offline.** The first login is online. After that the device keeps a hash of the user's PIN / password and their permission snapshot. An offline login expires after N days without a sync.
8. **Books.** The ledger is derived (gl.ts), so each side's reports are right once synced. Lock books (`books_locked_until`) syncs too, so a closed period stays closed offline.

### Verifying B3
Two desktops plus the cloud, both billing offline for a while, then reconnected. Check:
- no duplicate numbers;
- the cloud trial balance equals the sum of the devices';
- customer balances match;
- `stock_drift_check` is clean.

`tests/sync.test.ts` drives push and pull between two local databases.
