# Feedback (optional module `feedback`) — docs/30 §3

Customers rate a repair, a rental, a used device they bought or an ordinary bill on a public page; low ratings open a follow-up for staff; good ones are nudged to a Google review.

## Flow
- **Asking.** Automatic when the module is on and the source is switched on in Settings › Feedback: a repair is delivered (`repair.ts` deliver), a rental is fully taken back (`rental.ts`), a bill is posted (`sale-post.ts`; a bill with a used device asks as "Used device sold", repair / rental bills are skipped because their own event asks). Walk-in customers and contacts with no mobile are skipped; ordinary bills ask a customer at most once in *N* days. The link goes on WhatsApp (event `feedback_request`, template `feedback_request`, params customer / what it was for / link) after the source's delay (right away, 2 hours, next day) as a `whatsapp_send` job. Staff can also "Ask for feedback" on the record (`feedback.ask`; copy link / WhatsApp). One feedback row per record (`feedback_source_uq`), so asking again reuses the link.
- **Public page** `/f/[token]` (`src/app/(print)/f`, skipped by the auth proxy, rate-limited): overall stars, the source's star questions, "would you recommend us", comment. The customer may change the answer for `editDays`. Rating ≥ 4 with a Google review link set shows "Review us on Google" (click recorded).
- **Follow-up.** Rating at or below `lowRating.atOrBelow` opens a follow-up (assigned to `lowRating.assignTo`, due in `withinDays`); staff log calls / WhatsApp / notes and close it (`feedback.follow_up`, `feedback_follow_ups`).

## Screens
- **Feedback** (`/feedback`): KPIs (average, answered %, recommend %, open follow-ups), star spread, per-question averages, tabs (answered / waiting / follow-up / closed), filters, side panel with the record link and follow-up box; **Staff** view (`?view=staff`, `feedback.view_all_staff`) — average per staff member (the repair technician, the biller…). Without `view_all_staff` a user sees feedback on their own work only.
- **Repair CRM** (`/repairs/crm`, modules/repair.md): delivered repairs to call or message. Its panel can also send the company's Google review link. Ratings taken on a call and "call later" land here too, so Call back can hold rows without stars.
- On the record: a feedback chip / Ask button (`FeedbackSlot`) on the repair job (delivered), rental (returned), used device (sold) and bill pages.
- **Settings › Feedback** (`feedback.settings`): per source on / delay / title / questions; recommend and comment on/off; edit days; low-rating rule; Google review link.

## Data
`feedback` (source, source_id, subject, contact, staff_user_id, token, rating, aspects jsonb, questions jsonb snapshot, comment, recommend, submitted / edited / edit_until, google_clicked_at, follow_up none|open|closed, follow_up_user_id, follow_up_due) and `feedback_follow_ups` (kind, note, next_at, user). RLS on, service role only. Migration 0057.

## Code
`services/feedback-config.ts` (pure settings), `services/feedback.ts` (request / auto / submit / follow-up / lists), `app/(app)/feedback`, `app/(print)/f/[token]`, `components/feedback/*`. Tests: `tests/devices-feedback-video.test.ts`.
