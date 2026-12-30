# Google verification for YouTube — application pack

For the Google project `quikpair-youtube-515704` (account quikpairmail@gmail.com). One project serves both apps: **Quikpair** and **Quikpair ERP**. Prepared 30 December 2026 from Google's pages as they stood that day (links at the end). You review and submit; nothing here has been sent.

Verification removes the "Google hasn't verified this app" screen and the 100-person limit. Until then shops can still connect by going past the warning.

## 1. Before you submit

Already done in Google (checked 30 December 2026): app name Quikpair, support and developer email, home page `https://www.quikpair.com`, privacy link `https://www.quikpair.com/privacy-policy/`, terms link, authorised domain `quikpair.com`, status In production, both permissions added.

Still to do, in this order:

| # | What | Where | Why |
|---|---|---|---|
| 1 | Release Quikpair's new **Disconnect** (backend branch `fix/youtube-disconnect-privacy`) | Quikpair backend | Written, not released. It deletes the saved sign-in and ends the access at Google. YouTube's rules ask for both, and §2 promises it |
| 2 | Then release Quikpair's privacy policy with the YouTube section (frontend branch `docs/privacy-youtube`) | Quikpair website | Written, not released. The live page doesn't mention YouTube, and Google checks it |
| 3 | Release this app's corrected Android and location text on `/privacy` | Quikpair ERP (this repository) | The YouTube section and disconnect change are live since web-v0.2.106 |
| 4 | Prove you own `quikpair.com` | [Search Console](https://search.google.com/search-console), signed in as an owner or editor of the Google project | Required. If it is already verified under another account, add quikpairmail@gmail.com there as an owner |
| 5 | Record the demo video (§4) and upload it to YouTube as **Unlisted** | Your computer | Google asks for its link |
| 6 | Upload a square logo, 120 × 120 | Google Auth Platform › Branding | Optional; shown on the sign-in screen |

Also check that the home page has a visible link to the same privacy policy address. It did on 30 December 2026.

## 2. Privacy policy wording for www.quikpair.com

This is section 7 of the new policy. It covers both apps, because Google shows shops this one policy. **Publish it only after step 1 above**, so that the part about disconnecting is true.

> **YouTube and Google Data**
>
> Quikpair and Quikpair ERP let a business record videos of an item it repairs, buys, sells or rents, and keep them on YouTube. To do this we use **YouTube API Services**. By using this feature you agree to the [YouTube Terms of Service](https://www.youtube.com/t/terms). Google's handling of your data is described in the [Google Privacy Policy](https://policies.google.com/privacy).
>
> **What we access.** If you connect your own YouTube channel, we receive its ID, name and picture, and a token that lets us act on the channel. We read the upload status and length of the videos we uploaded, whether live streaming is available, and the names of your playlists so that we can find the one we created. We do not read your other videos, comments, subscribers or watch history.
>
> **What we do.** When your staff use the video feature, we upload the videos they record or choose, change the title or description of those videos, delete them, and start or end a live stream for a repair. Videos are uploaded as *unlisted*, and in Quikpair they are added to an unlisted playlist. The title and description can include your business name, the job number, the item, the reported problem, the technician's name and your staff's notes. Anyone who has the link to an unlisted video can watch it. If you do not connect your own channel, your videos are kept on Quikpair's channel in the same way.
>
> **What we store.** The channel's ID, name and picture, the token (encrypted), and the ID, length and status of each video. We use this only to provide the video feature. We do not sell it, use it for advertising, or share it with anyone except the providers that host our service.
>
> **How to stop.** Disconnect the channel in your Quikpair settings. We then delete the token and the channel's name and picture, and ask Google to end the access. If the same channel is still connected elsewhere in Quikpair, for example in another branch, access at Google continues until it is disconnected there too. We keep the channel's ID and the video IDs so that your earlier videos keep working. You can also remove access at any time in your [Google account's permissions](https://myaccount.google.com/permissions). Videos already on your channel stay there until you delete them. To have any other YouTube data we hold deleted, or to ask a question, email info@quikpair.com. We complete deletion within 7 days.
>
> **Limited Use.** Quikpair's use and transfer of information received from Google APIs to any other app will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

The matching section for Quikpair ERP is already written in this app's `/privacy` page (live since web-v0.2.106).

## 3. Why each permission is needed

Google Auth Platform › **Data access** › "How will the scopes be used?" accepts at most 1,000 characters for both permissions together. Paste this:

<!-- scopes:start -->
```text
Quikpair is repair shop software. Shop staff record short videos of a customer's device at drop-off, repair and hand-back, as evidence of its condition.

youtube.upload: uploads the video staff just recorded to the shop's own channel, or to Quikpair's channel, as unlisted. The customer watches it on their repair tracking page.

youtube: needed for actions on those same videos that youtube.upload does not allow: delete a video when staff delete it in the app, correct its title or description, add it to the app's playlist, and create and end a live stream of a repair.

Narrower scopes do not work: youtube.upload cannot delete or edit videos or manage live streams, and youtube.readonly cannot change anything. Without youtube, a shop could not remove a customer's video from the app.

Every action is started by staff. We do not read comments, subscribers, watch history or other videos. Tokens are encrypted. Data is not sold or used for ads.
```
<!-- scopes:end -->

## 4. Demo video

About 4 minutes, in English, screen recording with your voice or captions. Google wants to see the whole sign-in, the exact permissions, and each permission being used. Use a test shop with made-up customer details, and a YouTube channel you own.

**Prepare**
- Set the browser and Google account to English. On Google's permission screen, check the language at the bottom left says English.
- In [Google account permissions](https://myaccount.google.com/permissions), remove Quikpair first, so the full permission screen appears. **Use a test Google account for this.** Doing it on the Quikpair channel's account stops uploads for every shop.
- Never show a client secret, password or real customer.

| Time | Show | Say |
|---|---|---|
| 0:00 | www.quikpair.com, then scroll to the privacy policy link and open the YouTube section | "This is Quikpair, software for repair shops. This is our privacy policy, which explains how we use YouTube." |
| 0:25 | Sign in to the Quikpair test shop; open Settings › Repair Videos | "A shop can keep its repair videos on its own YouTube channel." |
| 0:40 | Press **Connect with Google**, choose the test account. Keep the whole address bar visible | "The shop signs in with Google." |
| 0:55 | The unverified-app screen, then the permission screen. **Stay on it for 10 seconds**, open the details of both permissions, then allow | "Quikpair asks for two permissions: to manage your YouTube videos, and to manage your YouTube account." |
| 1:20 | Back in Quikpair: the channel shows as connected | "The channel is now connected." |
| 1:30 | Open a repair, record a 10-second video, wait for the upload | "Staff record the device at drop-off. This uses the upload permission." |
| 2:00 | YouTube Studio on that channel: the video, marked Unlisted | "The video is on the shop's channel, as unlisted." |
| 2:15 | The customer's tracking page playing the video | "The customer can watch it here." |
| 2:30 | Rename the video in Quikpair; show the new title in YouTube Studio | "Changing the title uses the manage permission." |
| 2:50 | Start a short live stream on a repair, then end it (skip if live streaming is off on the test channel, and then remove live streaming from §3) | "The manage permission is also needed for live streams." |
| 3:15 | Delete the video in Quikpair; show it is gone from YouTube Studio | "When staff delete a video here, it is deleted from YouTube too." |
| 3:30 | Quikpair ERP: Settings › Video evidence › Connect with Google, permission screen, connected | "Quikpair ERP is our second app. It uses the same project and the same permissions." |
| 3:55 | Press **Disconnect**, then show Google account permissions without Quikpair | "The shop can stop the access at any time." |

## 5. Submit

1. Sign in to Google Cloud as quikpairmail@gmail.com and choose the project `quikpair-youtube-515704`.
2. **Google Auth Platform › Data access:** paste §3, paste the demo video's link, **Save**.
3. **Google Auth Platform › Verification centre:** press **Prepare for verification** (the name can differ slightly), check the details, then **Submit for verification**.
4. Watch the quikpairmail@gmail.com inbox. Google writes there with questions; answer in the same email thread.

Google's pages give no review time. Don't change the app name, links or permissions while it is being reviewed.

## 6. A separate form: YouTube's audit

This is **not** needed for the warning screen. It is needed only for more than **100 uploads a day**, a limit that all shops on this Google project share, in both apps.

Google's current page says that videos from unverified projects are **not** forced to be private, so unlisted uploads should work without the audit. Confirm it with one test video after connecting.

The form is the [YouTube API Services audit and quota form](https://support.google.com/youtube/contact/yt_api_form). It asks for screenshots of the privacy policy, home page and sign-in, a screen recording of an upload, and a test login. Type that login into Google's form yourself.

**Fix this first.** Quikpair's tracking page covers YouTube's player and hides its controls, logo and links (`RepairEvidencePlayer.vue`). YouTube's rules forbid blocking or hiding parts of the player, so the audit may be refused. Quikpair ERP uses YouTube's normal player.

## 7. Check these facts

- **Who runs the service.** Quikpair's policy names ATSCOM Technology Experts LLP and info@quikpair.com. Quikpair ERP's policy says "Quikpair" and adaminnovationsin@gmail.com. If the same company runs both, use the same name and email in both.
- **One Google project, two apps.** Google ends access for the whole project. If a shop connected the same Google account in both apps, disconnecting in one also stops the other, and it must connect again there.

## Sources

[Verification requirements](https://support.google.com/cloud/answer/13464321) · [Submitting](https://support.google.com/cloud/answer/13461325) · [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies) · [User data policy](https://developers.google.com/terms/api-services-user-data-policy) · [Quota and audits](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits)
