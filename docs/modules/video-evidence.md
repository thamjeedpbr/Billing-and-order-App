# Video evidence (optional module `video_evidence`) — docs/30 §4

Staff record a short video of a device at intake, during work and at hand-over (repair jobs), at buying / selling (used devices) and at hand-over / return (rentals). It protects the shop in a dispute and can be shown to the customer.

## Where the video goes (Settings › Video evidence, `video_evidence.settings`)
- **Our YouTube channel** (default): the platform's channel, unlisted. Super admin sets `youtube.client_id / client_secret / refresh_token / channel_id` in Super admin › Integrations (group YouTube): save the client ID and secret, then **Connect YouTube channel** fills in the other two; limits `video.max_minutes`, `video.uploads_per_day`.
- **Your own YouTube channel**: the shop connects its Google account (`/api/video/google/start` → `callback`, OAuth, scopes youtube.upload + youtube); the refresh token is sealed (`secret-box`) in `settings.video.own` and never sent to the browser. "Disconnect" clears it and ends the access at Google (`endGoogleAccess`), except when that channel is also the platform's, because Google would then stop the platform's uploads too.
- **Keep the file here**: no YouTube; the file goes to the app's file store through `/api/video/upload` (an API route, because server actions stop at 6 MB), up to `storageMaxMb`.

## Recording
One recorder per browser tab, kept outside React (`components/video/recorder-store.ts`) and shown by `VideoDock` in the app shell, so **a recording carries on while staff move to other pages**. `VideoEvidence.tsx` is the list and the buttons on the record.
- Camera in the browser (`MediaRecorder`), full screen on phones: pause / resume, switch camera, mute, pick camera / microphone, hide to a small REC pill. No microphone (or refused) → records without sound. The info bar (shop, record, stage, date-time) is burned into the picture. Stops at the max minutes / size, both shown before starting, with how many are left today.
- The pieces are kept on the device (IndexedDB, `video-box.ts`) while recording and until the upload is done: after a reload or crash the page offers "Cut short — Save now / Delete"; a failed upload waits with Retry (`retryOf` uses the same row again).
- YouTube: the server starts a resumable upload (`startUpload`), the browser sends it in 8 MB pieces and carries on from where it stopped (`video-upload.ts`), then `finishUpload` checks the video is on the channel. Kept in the app: one POST to `/api/video/upload`.
- An existing file can be uploaded instead; a video can be renamed (`renameVideo`).
- Needs `Permissions-Policy: microphone=(self)` and `proxyClientMaxBodySize` 95 MB (`next.config.ts`), and 95 MB on `/api/video/upload` in nginx (`deploy/vps/nginx-billing.conf` — **apply to the live server**). The desktop and Android apps allow the camera only (docs/18), so videos made there have no sound.

Permissions: `video_evidence.view / record / share / delete` (delete is dangerous: removes it from YouTube too). Tests: `tests/video-upload.test.ts`.

## Screens
- A **Videos** card on the repair job, used device and rental pages (`VideoSlot`), entity switched on in settings.
- **Videos** list (`/videos`): recent videos across the shop.
- The repair **tracking page** `/t/[token]` shows the videos marked "show the customer" (embedded with youtube-nocookie). Rental / used-device public pages: later.
- Housekeeping job `video_housekeep` (daily): marks uploads that never finished as failed.

## Data
`video_evidence` (entity repair_job|used_device|rental, entity_id, stage, title, provider youtube|storage, channel, youtube_id, storage_key, content_type, size, duration, status uploading|ready|failed|deleted, show_customer, error, recorded_by/at). RLS on. Migration 0057.

## Google verification
The application pack (privacy wording, permission reasons, demo script): `docs/setup/google-youtube-verification.md`.

## Not built
Live streaming (docs/30 slice F: Android RTMP → VPS relay).
