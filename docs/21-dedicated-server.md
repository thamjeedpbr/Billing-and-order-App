# 21 — Deploying a dedicated server for one customer (runbook)

**Who this is for:** an operator — or Claude Code — setting up a separate installation of the app for ONE customer, on
their own domain, with their own Windows / Mac installers. Follow the steps in order; each ends with a check. Every
command runs from the repository root on the operator's Mac unless it says otherwise.

**When to use it:** only when a customer must own the whole installation. Otherwise create the customer as a company
on erp.quikpair.com (docs/20) — one website, one installer, updates reach everyone.

**What the customer gets:** the website on their domain (e.g. `erp.rahmanstores.com`), their own Supabase project,
their own Super admin, a licence for N companies, and installers that activate and sync against their domain only.

> Rules for whoever runs this (people and AI agents alike)
> - Never put Quikpair's `LICENCE_PRIVATE_KEY` (file `~/quikpair-licence-keys.env`) on the customer's server — it signs
>   deployment licences; with it they could give themselves unlimited companies. The customer's server gets a NEW key pair.
> - Never commit secrets, the customer's keys, or the customer's `desktop/app.json` changes. Restore it after the build.
> - Never print a secret in a chat or log. Pipe generated values straight into `vercel env add` and the customer's key file.
> - Creating logins with passwords (Supabase users, the owner) is done by a person, not an agent.
> - Deploy from Quikpair's Vercel team and repository; do not hand the customer the source code (it holds the company limit).

---

## 0. Collect first

| Item | Example | Who provides |
|---|---|---|
| Customer name | Rahman Stores | Customer |
| Website address | `erp.rahmanstores.com` | Customer (they own the domain) |
| Companies allowed | 1 | Quikpair (sales) |
| Desktop app name shown to staff (optional) | Rahman ERP | Customer |
| Who will be their Super admin | owner@rahmanstores.com | Customer |
| Supabase account | the customer's own, or one Quikpair creates for them | Agree with customer |
| DNS access for their domain | for one CNAME record | Customer |

Name used below: `CUST=rahman` (short, lowercase, no spaces) — used for file and project names.

---

## 1. Supabase project (their database and logins)

1. supabase.com → **New project**: name `quikpair-erp-$CUST`, region **South Asia (Mumbai)**, generate a database
   password and save it in the customer's key file (step 2). Plan: Free to test, **Pro** for real use (never pauses,
   daily backups).
2. **Project Settings → API**: note the Project URL, the `anon` key and the `service_role` key.
3. **Connect** (top bar) → note two addresses, password filled in:
   - **Transaction pooler** (port **6543**) → `DATABASE_URL`
   - **Session pooler** (port **5432**) → `DATABASE_DIRECT_URL`
4. **Authentication → URL Configuration**: Site URL = `https://erp.rahmanstores.com`; add the same under Redirect URLs.
5. **Storage → New bucket**, four **private** buckets named exactly: `products`, `attachments`, `exports`, `statements`.

Check: the four buckets exist and are private; both addresses connect (`psql "<address>" -c 'select 1'`).

---

## 2. The customer's secrets (generated, never typed into chat)

Keep them in one file on the operator's Mac, `~/customers/$CUST/keys.env` (mode 600), and in the customer's password
manager. Generate:

```bash
mkdir -p ~/customers/rahman && chmod 700 ~/customers/rahman && umask 077
```

```bash
pnpm -s licence:keygen > ~/customers/rahman/keys.env
```

```bash
{ echo "DB_CRED_KEY=$(openssl rand -base64 32)"; echo "JOB_RUNNER_SECRET=$(openssl rand -hex 32)"; echo "CRON_SECRET=$(openssl rand -hex 32)"; echo "APP_SECRET=$(openssl rand -hex 32)"; } >> ~/customers/rahman/keys.env
```

The file now holds their own `LICENCE_PRIVATE_KEY` / `LICENCE_PUBLIC_KEY` (desktop licences for THEIR PCs) and four
random secrets. Add the Supabase database password to it by hand.

**The company limit** — signed with Quikpair's key (this is the one place Quikpair's key is used, and it stays on the
operator's Mac):

```bash
pnpm -s deployment:licence --to "Rahman Stores" --max 1 --domain rahmanstores.com --keys ~/quikpair-licence-keys.env > ~/customers/rahman/deployment-licence.txt
```

Check: `grep -c '=' ~/customers/rahman/keys.env` prints 6; `deployment-licence.txt` holds one line with a dot in it.

---

## 3. Database tables

```bash
export DATABASE_URL='<Transaction pooler, 6543>' DATABASE_DIRECT_URL='<Session pooler, 5432>'
```

```bash
pnpm db:migrate && pnpm db:custom
```

`db:migrate` creates every table; `db:custom` adds the database functions, security rules and the sync change log.
Both are safe to run again. Then `unset DATABASE_URL DATABASE_DIRECT_URL`.

Check: `pnpm db:custom` ends with `applied 0004_sync.sql`.

---

## 4. Vercel project (the website)

Use Quikpair's Vercel team (`adam-innovation-s-projects`); one project per customer.

```bash
vercel project create billing-rahman --scope adam-innovation-s-projects
```

Link the repository to it (Vercel dashboard → project → Settings → Git → connect `thamjeedpbr/Billing-and-order-App`,
production branch `main`), so every release on `main` reaches this customer too. Build settings come from `vercel.json`
(`pnpm build:next`, region Mumbai, a daily cron) — change nothing there.

**Environment variables** (Production). Values from step 1 and the files from step 2; pipe file values, never paste
secrets into a chat:

| Name | Value |
|---|---|
| `DATABASE_URL` | Transaction pooler address (6543) |
| `DATABASE_DIRECT_URL` | Session pooler address (5432) |
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key |
| `APP_URL` | `https://erp.rahmanstores.com` |
| `LICENCE_PRIVATE_KEY` | from `keys.env` — the CUSTOMER's, not Quikpair's |
| `DB_CRED_KEY`, `JOB_RUNNER_SECRET`, `CRON_SECRET`, `APP_SECRET` | from `keys.env` |
| `DEPLOYMENT_LICENCE` | the line in `deployment-licence.txt` |
| `APP_BASE_DOMAIN` | only if their companies get subdomains (e.g. `rahmanstores.com`); else leave out |
| `DESKTOP_DOWNLOAD_URL` | only if installers are published for download (step 7); else leave out |

A value from the key file, without showing it:

```bash
grep '^LICENCE_PRIVATE_KEY=' ~/customers/rahman/keys.env | cut -d= -f2- | tr -d '\n' | vercel env add LICENCE_PRIVATE_KEY production --scope adam-innovation-s-projects --project billing-rahman
```

(same pattern for `DB_CRED_KEY`, `JOB_RUNNER_SECRET`, `CRON_SECRET`, `APP_SECRET`;
`tr -d '\n' < ~/customers/rahman/deployment-licence.txt | vercel env add DEPLOYMENT_LICENCE production …`).

**Deploy and attach the domain:**

```bash
vercel deploy --prod --scope adam-innovation-s-projects --project billing-rahman
```

```bash
vercel domains add erp.rahmanstores.com billing-rahman --scope adam-innovation-s-projects
```

The customer adds the DNS record Vercel prints (a CNAME `erp` → `cname.vercel-dns.com`). HTTPS follows by itself.

Check: `https://erp.rahmanstores.com/api/health` answers `{"ok":true,"db":"up",…}`; `/login` loads.
If a build fails with "Can't resolve …/font/google/font", it is a Google Fonts download hiccup — redeploy.

---

## 5. Their Super admin, plan and company

1. **Super admin login** — a person creates it: their Supabase → Authentication → Users → Add user → email + strong
   password, tick Auto Confirm. Then (operator):
   ```bash
   DATABASE_URL='<5432 address>' pnpm db:superadmin <that user's id>
   ```
2. Sign in at `https://erp.rahmanstores.com/admin` → **Plans**: create one (setups they use: Cloud, A, B and/or C;
   PCs included; offline licence days 365 for offline shops).
3. **Businesses → New business** — a person fills it (it sets the owner's password): their company name, first shop,
   owner, the plan; **Data: This server's main database**. Then **Record payment** (or the trial) so paid-until is
   in the future.
4. On the company page create an **activation key** for their PCs.

Check: Businesses shows "1 of 1 companies allowed (licensed to Rahman Stores)" and no **New business** button; the owner
signs in at `https://erp.rahmanstores.com` and lands in their company.

---

## 6. Desktop installers for this customer

The installer carries the website address and the licence public key inside it, so each customer gets their own build.

1. Edit `desktop/app.json` (do NOT commit):
   ```json
   { "appUrl": "https://erp.rahmanstores.com", "licencePublicKey": "<LICENCE_PUBLIC_KEY from keys.env>" }
   ```
2. Optional name: in `desktop/electron-builder.yml` set `productName: Rahman ERP` (also not committed).
   **Required:** in the same file replace the `publish:` block with `- provider: generic` / `url: https://downloads.invalid`
   (also not committed). Otherwise their PCs auto-update to the public Billing & Orders releases (docs/18 §Releasing).
3. Build (needs ~6 GB free disk; check `df -h /System/Volumes/Data`):
   ```bash
   NODE_OPTIONS=--max-old-space-size=12288 pnpm build:desktop
   ```
   ```bash
   cd desktop && pnpm build && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --win --x64 --publish never
   ```
   ```bash
   CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --arm64 -c.mac.notarize=false --publish never
   ```
   Outputs in `desktop/release/`: `…-Setup-<version>.exe` (Windows x64) and `…-<version>-mac-arm64.dmg` (Apple
   Silicon). An Intel / universal Mac build is `--mac` with the config's own targets and needs more disk. The
   `build:desktop` step ends with a secret scan — it must say "no secrets".
4. Restore the repository: `git checkout -- desktop/app.json desktop/electron-builder.yml`, and move the installers out
   of `desktop/release/` to `~/customers/rahman/`.

Unsigned installers: Windows shows "Windows protected your PC" → More info → Run anyway; Mac → right-click → Open.
Signing needs a Windows code-signing certificate and an Apple Developer account (docs/18).

Check: install on a PC, choose **This PC**, enter the activation key → it activates against their domain (bill series
S1) and opens; with a plan including B/C it downloads the company first.

---

## 7. Optional

- **Subdomains for their companies** (`shopname.rahmanstores.com`): set `APP_BASE_DOMAIN=rahmanstores.com`, add
  `*.rahmanstores.com` under the Vercel project's Domains, and point their DNS to Vercel.
- **Download page + auto-update** (Settings › Desktop app): host the installers and the update files
  (`latest.yml`, `latest-mac.yml`) at a public address, set `DESKTOP_DOWNLOAD_URL` to it, and build with that address as
  the `publish:` url instead of `https://downloads.invalid`.
- **GitHub database step on each release:** the repository's workflow updates erp.quikpair.com's database only. For
  this customer, run step 3's two commands against their database after each release that changes tables.

---

## 8. Releasing an update to this customer

1. Merge to `main` → Vercel deploys their project automatically (it watches `main`).
2. If the release changes the database (new files under `drizzle/`), run step 3 against their database — before the
   deploy when the change only adds tables or columns.
3. New desktop version: bump `desktop/package.json` version, repeat step 6, send the installers (or publish them, step 7).

## 9. Final checklist

| Check | Expected |
|---|---|
| `https://<their domain>/api/health` | `{"ok":true,"db":"up"}` |
| Super admin › Businesses | "n of N companies allowed (licensed to <customer>)" |
| Owner sign-in | Lands in their company |
| Desktop activation with a key | Activated, series S1 |
| `git status` on the operator's Mac | Clean — no `app.json`, keys or installers committed |
| Quikpair's `~/quikpair-licence-keys.env` | Never copied to the customer or their server |
