# Video evidence (optional module `video_evidence`) — docs/30 §4

Staff record a short video of a device at intake, during work and at hand-over (repair jobs), at buying / selling (used devices) and at hand-over / return (rentals). It protects the shop in a dispute and can be shown to the customer.

## Where the video goes (Settings › Video evidence, `video_evidence.settings`)
- **Our YouTube channel** (default): the platform's channel, unlisted. Super admin sets `youtube.client_id / client_secret / refresh_token / channel_id` in Super admin › Integrations (group YouTube); limits `video.max_minutes`, `video.uploads_per_day`.
- **Your own YouTube channel**: the shop connects its Google account (`/api/video/google/start` → `callback`, OAuth, scope youtube.upload); the refresh token is sealed (`secret-box`) in `settings.video.own` and never sent to the browser. "Disconnect" clears it.
- **Keep the file here**: no YouTube; the file goes to the app's file store through `/api/video/upload` (an API route, because server actions stop at 6 MB), up to `storageMaxMb`.

## Recording
`components/video/VideoEvidence.tsx`: camera in the browser (`MediaRecorder`), an info bar burned into the picture (shop, record, stage, date-time), a timer stopping at the max minutes. YouTube: the server starts a resumable upload (`startUpload`), the browser PUTs the file straight to YouTube, then `finishUpload` checks the video is on the channel. Each video: stage, recorded by / at, "show the customer". `video_evidence.view / record / share / delete` (delete is dangerous: removes it from YouTube too).

## Screens
- A **Videos** card on the repair job, used device and rental pages (`VideoSlot`), entity switched on in settings.
- **Videos** list (`/videos`): recent videos across the shop.
- The repair **tracking page** `/t/[token]` shows the videos marked "show the customer" (embedded with youtube-nocookie). Rental / used-device public pages: later.
- Housekeeping job `video_housekeep` (daily): marks uploads that never finished as failed.

## Data
`video_evidence` (entity repair_job|used_device|rental, entity_id, stage, title, provider youtube|storage, channel, youtube_id, storage_key, content_type, size, duration, status uploading|ready|failed|deleted, show_customer, error, recorded_by/at). RLS on. Migration 0057.

## Not built
Live streaming (docs/30 slice F: Android RTMP → VPS relay).
