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
working while it builds. Only one update runs at a time. **Super admin › Server** shows the machine (CPU, load, memory,
disks), both copies of the app, whether an update build is running and how much memory it uses.

## What is kept on the server

After every **successful** release, older things are deleted automatically:

| What | Where | Kept |
|---|---|---|
| Releases | `/var/www/billing/releases/<time>-<sha>` | **Two**: the live one and the one that was live before it (what Roll back goes to). Chosen by name, not by date, so a release after a rollback keeps the good one. |
| Build files nginx serves | `/var/www/billing/shared/static` | The files of those two releases, plus anything else for one day (a browser tab still open on an older version). |
| The bundle | `/var/lib/billing-build/src/dist` (`billing.tgz` and its unpacked copy) | Nothing: deleted once `release.sh` unpacked it. |
| Next's build output | `/var/lib/billing-build/src/.next` | Only `.next/cache`, which makes the next build faster. Deleted when it is bigger than `BUILD_CACHE_MAX_MB` (update.env, default 2048). |
| Installed packages | `/var/lib/billing-build/src/node_modules`, pnpm's store in `/var/lib/billing-build` | `node_modules` stays (the next install is quick); `pnpm store prune` drops packages nothing uses any more. |
| Logs | `/var/lib/billing-update/logs` | The last 30 runs. |
| History | `/var/lib/billing-update/history.jsonl` | The last 200 runs. |

A failed update keeps its build output for the log; the next update starts by clearing it (`git clean`). A folder
that was set aside by hand (`current.manual-*`) is never deleted. If a rollback goes to a release whose build files
were cleaned, `rollback.sh` copies them back first.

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

## Open screens after an update (`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`)

A screen calls the server by action id. Without a fixed key, Next makes a random one for a build and every id changes,
so a POS left open on the old release gets "Failed to find Server Action". With the same key in every build, an id is
`SHA-1(key + file path in the project + ":" + export name)`, plus a first byte that describes the function's
parameters. The commit, the code inside the function and the folder it is built in make no difference.

An id still changes, and an open screen still has to reload, when the action's:

- file is moved or renamed, or the function is renamed or removed;
- parameters change (one added, removed, or newly used). `action({...})` actions always have the same first byte;
- position changes, for a `"use server"` written inside a component: those are numbered in the order they appear in
  the file, so adding one above can give its id to another. Prefer exported actions in their own file.

Old screens now reach the new code, so keep an action's input compatible with the release before it: make new fields
optional, or rename the action when its meaning changes.

Both builds read the key: the GitHub release (`ci.yml`, a repository secret) and the server's own update
(`/etc/billing/billing.env`). The running app reads `billing.env` too. **Use the same value in both places.** Unset or
empty works as before (a random key); a malformed key stops the build.

### Set it up once

1. On your own computer, in the repository folder, make the key and store it in both places. This never shows it.
   Replace `root@SERVER` with the server's login.
   ```bash
   K=$(openssl rand -base64 32)
   printf %s "$K" | gh secret set NEXT_SERVER_ACTIONS_ENCRYPTION_KEY
   printf '\nNEXT_SERVER_ACTIONS_ENCRYPTION_KEY=%s\n' "$K" | ssh root@SERVER 'sed -i "/^NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=/d" /etc/billing/billing.env && cat >> /etc/billing/billing.env'
   unset K
   ```
2. Check that it is there, without showing it. The first prints the secret's name, the second prints `1`:
   ```bash
   gh secret list | grep NEXT_SERVER_ACTIONS
   ssh root@SERVER 'grep -cE "^NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=.{44}$" /etc/billing/billing.env'
   ```
3. Release as usual with a tag. No separate restart is needed.
4. After that release, give the server's own updater the new version. A GitHub release doesn't replace it, and the old
   one ignores the key:
   ```bash
   ssh root@SERVER 'install -m 0755 /var/www/billing/current/deploy/vps/update-runner.mjs /usr/local/lib/billing/update-runner.mjs'
   ```

The first release with the key still changes every id once; the ones after it don't. Changing the key does the same, so
change it only if it leaked, in both places, and release straight after.

## Commands

```
sudo billing-update                 latest main
sudo billing-update web-v0.2.22     a branch, tag or commit
sudo billing-update check           what's new on GitHub since the running version
sudo billing-update rollback [rel]  the release before (the other of the two kept under /var/www/billing/releases)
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
- **The disk is filling up:** look at Super admin › Server. The usual causes are a large build cache (lower
  `BUILD_CACHE_MAX_MB`) or old logs elsewhere on the machine; the update itself keeps only what the table above lists.
- The runner (`update-runner.mjs`) and the `billing-update` command update themselves after each successful update.
  Changes to the `.service` / `.path` units only take effect after you re-run `setup.sh`.
