# Updating the VPS from GitHub (no GitHub Actions)

The server fetches the code from GitHub, builds it and releases it itself. You can start an update in two ways:

- **Super admin › Updates** in the app, or
- **`sudo billing-update`** on the server.

Both do the same thing. The app never runs a command itself. It only writes a request file to
`/var/lib/billing-update/inbox/`. `billing-update.path` notices the file and starts `billing-update.service`, which runs
`update-runner.mjs`.

| Step | What runs | As |
|---|---|---|
| Get the code | `git fetch`, then a checkout of the commit you asked for, in `/var/lib/billing-build/src` | billing-build |
| Install | `pnpm install --frozen-lockfile` | billing-build |
| Build | `BUILD_TARGET=node SKIP_TYPECHECK=1 next build`, then `pack.sh` | billing-build |
| Update databases | `db:migrate`, `db:custom`, `db:migrate:tenants`, then `db:permissions` | billing-build |
| Restart | `release.sh`: restarts copy 1, then copy 2, each health-checked, and rolls back on a failure | root |

The service runs at the lowest CPU and disk priority, on at most one core, with `MemoryMax=4G`, so Quikpair keeps
working while it builds. Only one update runs at a time. Status, logs (the last 30) and history are kept in
`/var/lib/billing-update/`.

**The server build skips the type check** (it needs about 12 GB of memory). Run `pnpm typecheck` and `pnpm test` before
you push.

## One-time setup (as root on the VPS)

1. Copy the scripts to the server and re-run setup. It is safe to re-run: it adds the `billing-build` user, the spool
   folders, the units and a deploy key.
   ```bash
   scp -r deploy/vps quikpair:/tmp/billing-setup && ssh quikpair 'bash /tmp/billing-setup/setup.sh erp.quikpair.com'
   ```
2. Add the public key that setup prints (`/var/lib/billing-build/.ssh/id_ed25519.pub`) in GitHub: open the repository,
   then **Settings › Deploy keys › Add deploy key**. Leave **Allow write access** unticked.
3. Check `/etc/billing/update.env`. `BILLING_REPO` is the repository and `BILLING_BRANCH` is the branch an update
   installs by default. A public repository can use its `https://` address and needs no key.
4. In `/etc/billing/billing.env`, set `DATABASE_DIRECT_URL` to the direct (session, port 5432) Supabase connection.
   Migrations need it. If it is empty, `DATABASE_URL` is used.
5. Try it:
   ```bash
   sudo billing-update check
   ```
   Then run `sudo billing-update` to install the latest `main`.

## Commands

```
sudo billing-update                 latest main
sudo billing-update web-v0.2.22     a branch, tag or commit
sudo billing-update check           what's new on GitHub since the running version
sudo billing-update rollback [rel]  the release before (or a folder under /var/www/billing/releases)
billing-update status | log         the last run
journalctl -u billing-update -n 100
```

## If something goes wrong

- **The build ran out of memory:** run `systemctl edit billing-update`, add `[Service]` and `MemoryMax=5G` on the next
  line, and raise `BUILD_HEAP_MB` in `update.env` to about 500 MB under that limit. Run `deploy/vps/check-capacity.sh`
  first to see what the machine has free.
- **GitHub refused the server:** the deploy key is missing or was added to another repository.
- **Stopped at Update databases:** the live app is unchanged, but some migrations may already have run. Migrations are
  written so the old code keeps working with them. Fix the problem, push and update again.
- **Stopped at Restart:** `release.sh` put the previous version back on its own.
- The runner (`update-runner.mjs`) and the `billing-update` command update themselves after each successful update.
  Changes to the `.service` / `.path` units only take effect after you re-run `setup.sh`.
