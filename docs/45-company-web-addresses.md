# 45 — A company's own web addresses

Status: **built 2027-01-02**, server step not installed on the live server yet (see "First-time setup").

A company can have two addresses of its own, next to the shared `erp.quikpair.com`:

| | Example | Who adds the DNS record |
|---|---|---|
| Subdomain | `rahmanstores.quikpair.com` | us, once: `*.quikpair.com` (by hand, or the server does it with a Cloudflare token) |
| Own domain | `erp.theirshop.com` | the company, where its domain is managed |

On such an address the sign-in page names the company and only its logins work. The shared address keeps working for
everyone. A super admin signs in, and uses "Log in as", on the shared address only.

## Connecting a company's domain
1. Super admin › Businesses › the company › **Web address** › Add: type the domain. A name under their domain
   (`erp.theirshop.com`) is better than the bare domain: their website and email stay as they are.
2. The company adds a DNS record: type **A**, name as typed, value = this server's IP. On Cloudflare: **DNS only**. An
   AAAA record for the same name must go, or point to this server.
3. Within a few minutes the box says **Working**, or says what is wrong. The certificate renews by itself.

Only once an address works do new customer links use it (bills, statements, repair tracking, QR codes, WhatsApp, the
password reset email): own domain first, then the subdomain, then the shared address. Old links on the shared address
keep working. Changing or clearing an address stops links and printed codes made with it.

## How it works
- `business_addresses` (control database): one `subdomain` and one `domain` row per company, with `live_at`,
  `checked_at` and `last_error`. `businesses.subdomain` is still the name itself.
- `lib/db/tenant.ts` `businessForHost()` finds the company by subdomain or by own domain. Rules for names:
  `lib/platform/address.ts` — **add a name to `RESERVED_SUBDOMAINS` when another app gets an address on quikpair.com.**
- `lib/company-origin.ts` `companyLinkOrigin(businessId)`: where its links point.
- `deploy/vps/domains-runner.mjs`, every 3 minutes as root (`billing-domains.timer`): reads
  `GET /api/cron/addresses`, checks DNS, gets one certificate per address (Let's Encrypt, HTTP check), writes its own
  nginx file `billing-domains`, runs `nginx -t` (the old file comes back if that fails), reloads, and reports with
  `POST /api/cron/addresses`. A name another site on the server uses is refused. After a refused certificate it waits
  an hour.

## First-time setup on the server
1. Release this version, then set `SERVER_IP=` in `/etc/billing/billing.env` and restart both copies.
2. From the release's `deploy/vps`: `sudo bash install-domains.sh`.
3. Subdomains, either:
   - put a Cloudflare token ("Edit zone DNS", limited to `quikpair.com`) in `/etc/billing/cloudflare.env`; the server
     adds `*.quikpair.com` itself and never changes an existing record; or
   - add the record by hand: A, `*`, the server's IP, DNS only.

`billing-update` does not reinstall these scripts: run `install-domains.sh` again when `deploy/vps/domains-runner.mjs`,
`nginx-billing-app.conf` or the two units change. Log: `journalctl -u billing-domains -n 30`.

## Limits
- Links made on a shop PC (desktop) use the shared address.
- Connecting Google Drive or YouTube returns to the shared address, so do that signed in there.
- An address longer than 46 letters is refused.
