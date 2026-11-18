# Android offline trial (A0, docs/24 §3.3)

Question: can a tablet run the app's own server and database, so it bills with no PC and no internet and syncs
later like a shop PC? Results are in docs/24 §3.3a. This folder is the trial's tooling — nothing here ships.

## What is here
| File | What it does |
|---|---|
| `pg-server.mjs` | The tablet's database: **PGlite** (Postgres as WebAssembly) behind a normal Postgres address on 127.0.0.1, so the app's driver and code connect unchanged. |
| `01-migrate.ts` | Brings an empty database to the app's schema the way a shop PC does (`bootSchema`). |
| `02-bill-bench.ts` | Saves bills with the app's own posting code and times them. |
| `03-features.ts` | The Postgres features the app leans on, one line each: PASS / FAIL. |
| `pg-multi.mjs` | Test harness only: several PGlite databases behind one address, so the sync tests (website + PCs) run unchanged. |
| `04-durability.mjs` | Counts writes and flushes per COMMIT: PGlite as shipped (0 flushes), then with flushing switched on. |
| `one-process.mjs` | Database and app server in ONE Node process, started together, schema step skipped when current — the faster start. Runs on the device, from the payload folder. |
| `device/*.sh` | The scripts run on the Android device over `adb shell` (start the database, schema + seed, bill timing with memory trace, Node flag comparison, full start). |
| `apk/` | A throwaway Android app that unpacks the payload, starts Node itself and shows the server in a WebView. Its `assets/` and `jniLibs/` are not in git (see below). |
| `setup-page-on-android.png` | The app's "Set up this PC" page, served from inside the emulator. |

## Running it again
Install once (kept apart from the app's own packages):
```bash
cd spikes/android-offline && pnpm install --ignore-workspace
```
Start the database (leave it running; `--data memory` keeps nothing):
```bash
node spikes/android-offline/pg-server.mjs --port 55440 --data /tmp/billing-pglite --max 8
```
Then, from the repo root, with **both** variables on the PGlite address (never the live database):
```bash
export U=postgres://postgres:postgres@127.0.0.1:55440/postgres
```
```bash
SPIKE_DB=$U DATABASE_URL=$U DATABASE_DIRECT_URL=$U pnpm exec tsx --tsconfig tsconfig.probe.json spikes/android-offline/01-migrate.ts
```
```bash
DATABASE_URL=$U DATABASE_DIRECT_URL=$U SEED_ADMIN_AUTH_USER_ID=11111111-1111-4111-8111-111111111111 pnpm db:seed
```
```bash
SPIKE_DB=$U pnpm exec tsx --tsconfig tsconfig.probe.json spikes/android-offline/02-bill-bench.ts
```
```bash
SPIKE_DB=$U pnpm exec tsx --tsconfig tsconfig.probe.json spikes/android-offline/03-features.ts
```
The app's test suites against PGlite (one file at a time; the backup test hangs on PGlite, see docs/24 §3.3a):
```bash
TEST_DATABASE_URL=$U pnpm exec vitest run --no-file-parallelism --exclude tests/desktop-backup.test.ts --exclude '**/node_modules/**' --exclude '.claude/**'
```
The sync tests need the harness instead of `pg-server.mjs` (migrate + seed its `postgres` database first, as above):
```bash
node spikes/android-offline/pg-multi.mjs --port 55460
```
```bash
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55460/postgres pnpm exec vitest run --no-file-parallelism tests/sync-engine.test.ts tests/sync-client.test.ts tests/sync-capture.test.ts tests/sync-reviews.test.ts tests/sync-inbox-origin.test.ts
```

Flushing (needs no database running):
```bash
node spikes/android-offline/04-durability.mjs
```

## The Android half
Run on 2026-11-18 on an **Android 14 emulator** (4 GB, 4 cores, Apple Silicon Mac) — not a real tablet. The emulator,
its image and the test tablet were removed afterwards; `sdkmanager "emulator" "system-images;android-34;default;arm64-v8a"`
and `avdmanager create avd` bring them back (the emulator wants ~7.4 GB of free disk to start).

**Node for Android.** `nodejs-lts` 24.22.3 for aarch64 from Termux (`packages.termux.dev`, checksums checked against
the package index) with its libraries: libc++, openssl, c-ares, libicu, libsqlite, zlib. Trial only — a release
builds its own Node.

**The payload** (a folder, pushed to `/data/local/tmp/bo` for the `adb shell` runs and zipped into the app):
| Folder | From |
|---|---|
| `node`, `lib/` | Termux's `bin/node` and the nine `.so` files it needs |
| `pglite/` | `pg-server.mjs` + `node_modules/@electric-sql/{pglite,pglite-socket}` (no links) |
| `server/` | `desktop/server` (`pnpm build:desktop`: `app/`, `drizzle/`, `boot.cjs`) without `sharp` and `@img` |
| `schema/` | today's `drizzle/` + `boot.cjs` bundled from `scripts/desktop-boot.ts` |
| `tools/` | `seed.cjs`, `bench.cjs`, `features.cjs` — `scripts/seed.ts`, `02-bill-bench.ts`, `03-features.ts` bundled |

Bundling one tool (the same for each):
```bash
pnpm exec esbuild spikes/android-offline/02-bill-bench.ts --bundle --platform=node --target=node22 --format=cjs --alias:server-only=./scripts/stubs/server-only.ts --external:@opentelemetry/api --external:critters --external:sharp --outfile=payload/tools/bench.cjs
```

**Over `adb shell`** (after `adb push payload/. /data/local/tmp/bo/` and pushing `device/*.sh` there):
```bash
adb shell 'sh /data/local/tmp/bo/db-start.sh bench && sh /data/local/tmp/bo/db-schema.sh && sh /data/local/tmp/bo/bench.sh 100'
```
```bash
adb shell "sh /data/local/tmp/bo/variant.sh '--liftoff-only'"
```

**The app.** Put Node at `apk/app/src/main/jniLibs/arm64-v8a/libnode.so` and the payload (without `node`) at
`apk/app/src/main/assets/payload.zip`, then:
```bash
ANDROID_HOME=/opt/homebrew/share/android-commandlinetools gradle -p spikes/android-offline/apk assembleDebug
```
```bash
adb install -r spikes/android-offline/apk/app/build/outputs/apk/debug/app-debug.apk
```
```bash
adb shell am start -W -n com.quikpair.billing.spike/.MainActivity
```
```bash
adb logcat -d -s 'BOSPIKE:V'
```
The start times in docs/24 §3.3b are from four launches of this app (one first-ever, three after `am force-stop`)
and five runs of `one-process.mjs` inside the app's sandbox (`adb shell 'run-as com.quikpair.billing.spike sh'`).
The kill test of §3.3a was one manual `kill -9` of `pg-server.mjs` during `02-bill-bench.ts` on the Mac — there is
no script for it.
