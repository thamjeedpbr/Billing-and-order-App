# 23 — Android tablet app

An APK for counter and waiter tablets. It shows the website full-screen (switching to the shop PC when the internet
drops), or works straight on the shop PC on the Wi-Fi (docs/18 §7d). The screens are the website / the shop PC's app
itself: one code base. Only the small shell in `android/` is Android code.

## How the tablet connects (2026-11-04)
- **First start: Connect this tablet** (`assets/connect.html`, bridge `window.BillingConnect`, answered only on the
  app's own pages). On opening it looks for shop PCs on the Wi-Fi by itself; with one found it asks "Found the shop PC
  X — connect this tablet to it?"; several → a list; none → what to turn on, and **Type its address** (IP + port 3017).
  The second choice is **Online** (it also says whether the website answers from this tablet).
- **This tablet** (2026-11-19, offline builds only — `-Poffline=true`, debug until activation exists): the tablet
  runs the app's own server and database itself (`OfflineHost.kt` starts `tablet/host.ts`), so it bills with no PC
  and no internet; `assets/starting.html` shows while it starts. It is activated first (`assets/activate.html`: the admin's sign-in or an activation key, as a PC) and, on a plan with cloud sync, downloads the business and keeps in step with the website. Design and status: docs/24 §3.3d, §3.3f.
- **Online** = the website with the shop PC fallback (below). **Shop PC** = the shop PC's own pages
  (`http://<ip>:<port>`) — for a company that runs offline only (the website turns its users away), or one that wants
  its tablets on the PC. Staff sign in with the logins on that PC.
- The choice is kept (SharedPreferences `mode`, `pc_*` with the PC's business id). **Change connection** — no sign-in
  needed — on the sign-in page, the user menu, the website's "This business runs on its own PCs" page
  (`ConnectionSwitch`, via `window.desktop.connection` / `changeConnection`) and the offline screen.
- **Shop PC off or moved:** the offline screen ("The shop PC can't be reached"), asking it again every 5 s; if it
  doesn't answer at its address, the tablet looks for the **same business** on the Wi-Fi at most every 30 s and
  follows it to its new address (toast), back to the same page.
- **Finding a shop PC** (`Net.findHosts`): a UDP broadcast "who's there?" that shop PCs answer (port 3017 UDP,
  `desktop/src/lan-scan.ts` `answerDiscovery`) — about a second, and beyond a /24 — plus the port scan of the /24 on
  3017–3019 for Wi-Fi that drops broadcasts. Every answer is then checked on `/api/health`.

## What it does
- **The website, full-screen.** `MainActivity` is one WebView on `BuildConfig.APP_URL` (`-PappUrl`, default
  `https://erp.quikpair.com`). The screen stays on. Links to other sites (WhatsApp, maps…) open outside the app.
  Android's Back goes back in the page (Android 16 only calls `onBackPressed` for an app targeting it when the
  activity sets `android:enableOnBackInvokedCallback="false"`; the manifest does).
- **Shop PC fallback** (`Fallback.kt`, `Net.kt`). It follows the desktop rules exactly:
  - Every 5 s it asks the website for `/favicon.ico`. After two misses, or a page that fails to load, it opens the first
    saved shop PC that answers `/api/health` with this business's id, on the same page.
  - If none of the saved addresses answers, it searches the tablet's Wi-Fi (the /24 around it) on ports 3017–3019, at
    most once every 30 s.
  - It goes back to the website once the website answers twice in a row and nobody has used the tablet for 15 s: a
    touch, a key of a hardware keyboard or scanner (`dispatchKeyEvent`), or typing on the on-screen keyboard (the shop
    PC's page reports it through `BillingAndroid.active()`).
  - A tablet Android restarted while on a shop PC page opens the chosen connection again (the new `Fallback` no longer
    knows that PC, so its page would have had no bridge and no way back).
  - A blue note on the shop PC's pages, plus a toast on each switch.
- **The bridge** (`window.BillingAndroid`). `src/lib/desktop.ts` adapts it to the `window.desktop` shape, so the web
  app needs no Android-specific code:
  - `rememberHosts`: the company's shop PC list, taken from the website only, stored in SharedPreferences.
  - `checkHost` / `findHosts`: the **Check** and **Find shop PC on this Wi-Fi** buttons on Settings › Business.
  - `print`: Android's print screen (`PrintManager` + the WebView's print adapter). A WebView has no `window.print`,
    so every Print button calls `printPage()` (`src/lib/desktop.ts`).
  - `saveFile`: a file the page made (CSV export, statement or invoice PDF, e-invoice JSON, label commands) is written
    to the tablet's **Downloads** folder (`src/lib/download.ts` → `saveBlob`); a WebView can't download a `blob:` link.
    Before Android 10 it goes to the app's own Download folder. At most about 30 MB.
  - Calls answer the website or the shop PC in use only.
- **Downloads** of the site's own files (`/reports/…/download`) go through Android's download manager with the
  sign-in cookie; a link to another site still opens outside the app.
- **Take photo** (an image input with `capture`: repair job photos, attachments, used phones) opens the camera app.
  The picture is written to the app's cache through `CaptureProvider` (not exported, deleted after a day), so it never
  lands in the gallery. Without the camera permission, or with no camera app, the file picker opens instead.
- **Location** ("my position" on van-sales stops): the page may ask, on the website / shop PC in use only, after
  Android's location permission. The manifest now names `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` — say so on
  Play's Data safety form at the next upload. It needs https, so not on a shop PC page.
- **No backup of the app's data** (`allowBackup="false"`, `res/xml/data_extraction_rules.xml`): the sign-in cookie
  doesn't go into a cloud backup or onto a new tablet; a new tablet chooses its connection and signs in again.
- **Plain http to the shop PC** is allowed by `res/xml/network_security_config.xml`, because the shop PC's address is
  per company and can't be listed in advance.

## Limits
- **Not tried on a tablet yet (2026-11-25):** downloads, Take photo, location, the Back fix and the idle check were
  compiled (`gradle :app:compileDirectDebugKotlin`) but not run on a device — try them before the next release.
- **Camera scan on a shop PC page** can't work: `http://192.168.x.x` is not a secure context, so the WebView gives the
  page no camera. Scan with a hardware scanner there.
- **The shop PC is trusted by its answer on the Wi-Fi** (`/api/health` with the business's id, plain http): someone on
  the shop's Wi-Fi could answer in its place while the website is down. Keep the shop Wi-Fi closed to customers.
- **Scale:** no Web Serial in Android's WebView, so the weighing scale's cable doesn't work. Type the weight instead.
- **Printing:** receipts go through Android's print screen, not silently, unless a network or Bluetooth printer is chosen under
  MORE › Printer for this counter (kitchen-orders.md §3a). Kitchen tickets print to network printers
  (from the server, a shop PC, or "This tablet" itself) and to **Bluetooth printers** paired with the tablet: set the
  printer to Bluetooth in Settings › Printers, then on the tablet "Use on this device" picks it from the paired devices
  (or 🖨 on the station screen). The app then prints that printer's tickets while it is open — Bluetooth Classic serial
  (SPP), which nearly every 58/80 mm thermal printer speaks; Android 12+ asks once for "Nearby devices". BLE-only
  printers are not supported yet. The Windows app does the same through the printer's outgoing Bluetooth COM port.
- **Updates:** no silent auto-update outside the Play Store — see **Updates** below. Install the new APK over the old
  one: data is on the website or the shop PC, so nothing is lost. This only works if every version is signed with the
  same key (below).
- **Android 8 (API 26) or later.** Built for API 36 (Play's minimum from 31 Aug 2026): Android 15+ draws it
  edge-to-edge, so `MainActivity.keepClearOfSystemBars` pads the page clear of the bars, the cut-out and the keyboard.


## New orders with the app closed (2027-01-01)
A WebView has no Web Push, so the app gets new orders through **Firebase Cloud Messaging**. Who is told, when and how often is the same as for browsers (docs/41 §7, `services/push.ts`).

**Set it up once (Super admin):**
1. console.firebase.google.com › Create a project. Google Analytics isn't needed.
2. Add app › **Android**, package name `com.quikpair.billing`. Download **google-services.json**, and skip the other steps shown there.
3. Project settings (gear) › Service accounts › **Generate new private key**. This file is a secret: don't email it or put it in the code.
4. Super admin › Integrations › **Android app messages — Firebase**: open each file, copy everything, paste it in its box, **Save**, then **Check**.

**On each tablet:** Settings › Order alerts › This device › **New orders with the app closed**, and allow notifications. It is for the person signed in; signing out ends it.

**How it works**
- No app build holds the project. The website hands `google-services.json`'s four values to the app when somebody switches it on (`OrderPush.configure`), and the app keeps them for its next start.
- `push_subscriptions.endpoint` = `fcm:<token>` with empty browser keys. `lib/fcm.ts` signs in with the service account and sends a data message, high priority, kept 15 minutes for a tablet that is off. The app makes the notification itself (`OrderPush.kt`): channel **New orders**, own ring of 7 seconds, once per order.
- With the website on screen there is no notification: the page's own alert rings. Opening the app clears the notifications; a tap opens the order.
- Firebase may give a tablet a new address: the next page with the app open hands it over (`appPushMovedAction`).

**Limits**
- The tablet needs Google Play services and the internet. Only the **Online** connection: a tablet on a shop PC is not known to the website.
- Repair jobs (modules/repair.md §Phone alerts) come the same way, with `kind: repair`: their own channel and the usual sound, shown also while the app is open.
- After **Force stop** in Android's settings nothing arrives until the app is opened again. Some makers stop closed apps to save battery: set the app's battery use to **Unrestricted** on those.
- Google Play's Data safety form must say that the app collects a device ID for app functionality.

## Updates
- **Most changes need no new APK:** the screens are the website, so a website deploy reaches every tablet on its next
  page load. A new APK is only for the shell (fallback, printing, this check).
- **Update available** (`Updates.kt`, `MainActivity.checkForUpdate`): when the app opens or comes back to the front, at
  most every 4 hours, it asks the website's **`/download/latest`** (JSON: newest release version + its APK link, from
  `lib/desktop/releases.ts`). A newer version than the tablet's → a dialog: **Download** opens the APK in the browser
  (or `/download/android` when the release has no APK link), the staff open the file and tap Update; **Later** asks again
  after a day. On the shop PC (no internet) there is simply no check.
- **Only in the `direct` build** (`BuildConfig.SELF_UPDATE`). The `play` build never asks: Google Play updates it, and
  Play's rules forbid an app updating itself any other way.

## First start and sign-in
- No token or pairing: the tablet opens the website and staff sign in with their own username / password, as in a
  browser. The company must already exist (made by the super admin, Super admin › Businesses). The APK alone gives
  nothing without a login.
- The shop PC list (docs/18 §7d) reaches the tablet with the first signed-in page, so a tablet must be signed in online
  once before it can fall back to the shop PC.

## Building
`android/` is a plain Gradle project (AGP 8.9, Kotlin 2.1, no AndroidX libraries). It needs JDK 17 and the Android SDK
(platform 36). Two flavors of one app — same id `com.quikpair.billing`, same key, so a tablet can move between them:
- **direct** — the APK on the download page, with its own "Update available";
- **play** — the bundle (.aab) for Google Play, without it.
```bash
cd android && gradle assembleDirectRelease bundlePlayRelease -PappVersion=0.3.0
```
Outputs: `app/build/outputs/apk/direct/release/app-direct-release.apk` and
`app/build/outputs/bundle/playRelease/app-play-release.aab`. Without a release key both are signed with the debug key,
which is fine for trying on a tablet (Play won't take that bundle).

## Releasing (same release as the desktop app)
`.github/workflows/desktop-release.yml` has an `android` job. The same `desktop-v*` / `v*` tag builds the APK with that
version (`versionCode` = major·10000 + minor·100 + patch) and attaches it to the same release of the public releases
repo as `Quikpair-ERP-<v>.apk` (`Billing-and-Orders-<v>.apk` up to 0.2.38). With R2 set up it also goes into `desktop.json`.
- **Download page:** `/download` shows Windows, Mac and **Android tablet**, with the visitor's own system first.
  `/download/android` always gives the newest APK, and Settings › Desktop app has the button too.
- **Signing (do this once, keep the key forever):**
  ```bash
  keytool -genkeypair -v -keystore billing-release.jks -alias billing -keyalg RSA -keysize 2048 -validity 10000
  ```
  ```bash
  base64 -i billing-release.jks | pbcopy
  ```
  Repository secrets: `ANDROID_KEYSTORE_BASE64` (the copied text), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
  (`billing`), `ANDROID_KEY_PASSWORD`. Keep the `.jks` and its passwords somewhere safe outside the repo: a lost key
  means every tablet must uninstall and reinstall. Without the secrets the job warns and signs with a throwaway key.
- `vars.APP_URL` overrides the website the app opens (a dedicated server, docs/21).

## Google Play (2026-11-05)
The app is **Quikpair ERP** (`com.quikpair.billing`) in the ADAM INNOVATIONS developer account — a personal account, so
Google asks for a **closed test with at least 12 testers for 14 days** before the app may go to production.

**Once, by hand in Play Console** (Claude can't do these: they take your keys, passwords or legal answers):
1. **Play App Signing — done: Google's key.** Play Console made the app signing key when the app was created (App
   integrity › App signing shows it "In use"); the original `billing-release.jks` wasn't at hand for PEPK. Play signs
   what users install with that key; the CI keystore (`ANDROID_KEYSTORE_*` secrets) becomes the **upload key** with the
   first bundle. So the download-page APK and the Play app are signed differently and can't update each other: a
   tablet must uninstall one to install the other. Android App Links for the Play app need the SHA-256 shown on that
   page in `/.well-known/assetlinks.json`.
2. **First bundle — no hand upload needed.** On 2026-11-05 the `play` job uploaded the first bundle of this new app
   through the API as an internal-testing draft (Play's older rule of a hand-made first release didn't apply). The
   bundle is also kept as the run's `play-bundle` artifact if a hand upload is ever wanted. Mind the version: a test
   run with 1.2.3 put versionCode 10203 into Play — discard such a draft, and never roll out a code higher than the
   real release line.
3. **App content** (Policy › App content): privacy policy URL `https://erp.quikpair.com/privacy` (public page,
   `src/app/(print)/privacy`), app access — a demo login for Google's reviewers (Quikpair ERP needs a sign-in): in
   Super admin › New business create "Quikpair Demo Shop" with a reviewer owner email + password, then
   `pnpm demo:fill --business <id>` (scripts/demo-business.ts: the screenshot meat shop — 3 stations, 21 products;
   refuses a business that already has products) and give that email + password in App access, ads: none, content rating questionnaire, target
   audience 18+, data safety (what the app sends: account email / name, business records; encrypted in transit; users
   can ask for deletion), government app: no, financial features: none.
4. **Store listing:** short and full description, the 512×512 icon (`desktop/build/icon.png` scaled), a 1024×500
   feature graphic, phone screenshots and 7-inch / 10-inch tablet screenshots.
5. **Upload access for CI:** in Google Cloud, a service account with a JSON key and the *Google Play Android Developer
   API* turned on; in Play Console › Users and permissions, invite its email with **Release apps to testing tracks**
   (plus **Release to production** later) for Quikpair ERP. Repository secret `PLAY_SERVICE_ACCOUNT_JSON` = that JSON.
   Done 2026-11-05 except the key: `quikpair-erp-play@adam-innovations-427211.iam.gserviceaccount.com` (project
   ADAM INNOVATIONS) is invited for Quikpair ERP only; its JSON key and the secret are made by hand.
6. **Closed test:** create the closed testing track (`alpha` in the API), add 12+ testers (an email list or Google
   Group), keep it running 14 days, then **Apply for production**. Set up 2026-11-05: track "Closed testing - Alpha",
   testers = the Google Group `adam-innovations-testers@googlegroups.com` (the same group as the Ahlan apps — anyone
   who joins it can opt in), feedback to adaminnovationsin@gmail.com, all 178 countries, and a draft release
   205 (0.2.5). Play won't send it for review until every App content item (step 3) is done. Testers join the group
   (https://groups.google.com/g/adam-innovations-testers), then open https://play.google.com/apps/testing/com.quikpair.billing
   → **Become a tester** → install from Play, and keep it installed 14 days. Sent for review 2026-11-05 06:15 UTC
   (Managed publishing off: it goes live to testers by itself once approved, typically within 7 days). Play's
   quick check had cached a 404 for `/privacy` (the URL was entered minutes before the page was deployed), so the
   privacy policy URL in App content is `https://erp.quikpair.com/privacy?lang=en`: same page, a URL Play hadn't fetched.

**Download page (2026-11-07):** `/download`'s Android card leads with Google Play. `playListed()`
(`lib/desktop/releases.ts`) asks Play for the store page at most every 3 h: while it answers 404 (closed test) the card
shows *testing now* with two links — join the testers group, then the Play test page → Become a tester; once it answers
200 (production) the card shows Google's "Get it on Google Play" badge to the store page instead, with no code change.
The APK download stays under it; the card says to pick one, since the two are signed differently (step 1 above).

**Every release after that** (`.github/workflows/desktop-release.yml`, job `play`): a `play-v*` tag (Play only) or a
`v*` tag (everything) builds the bundle with the release's version (`versionCode` must only grow: the release stops up
front if an earlier `play-v*` / `v*` tag has this version or higher) and, once every other build of the run has passed,
uploads it to `vars.PLAY_TRACK` (default
`internal`; `alpha` = closed test, `production` once allowed) as `vars.PLAY_RELEASE_STATUS` (default `draft`: you press
**Roll out**; `completed` sends it at once). The tag message is the "What's new". Without the secret the job only notes
it and the bundle stays under Artifacts; a Play failure never holds up the desktop release. A `desktop-v*` tag no
longer goes to Play.

