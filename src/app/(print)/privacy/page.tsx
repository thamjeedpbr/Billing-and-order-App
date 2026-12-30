import { Wordmark } from "@/components/brand/Logo";

/**
 * Public privacy policy (no login) — the URL given to Google Play (App content › Privacy policy) and linked from the
 * store listing. Facts confirmed by the owner on 2026-11-05: run by Quikpair, contact adaminnovationsin@gmail.com,
 * data deleted within 30 days of an account closing. Keep it in step with what the app actually collects.
 */
export const metadata = { title: "Privacy policy · Quikpair ERP", description: "How Quikpair ERP collects, uses and protects data" };

const CONTACT = "adaminnovationsin@gmail.com";
const UPDATED = "30 December 2026";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-7">
      <h2 className="text-[17px] font-bold text-ink">{title}</h2>
      <div className="mt-2 space-y-2 text-[14px] leading-relaxed text-ink">{children}</div>
    </section>
  );
}

export default function PrivacyPage() {
  const mail = <a className="font-semibold text-brand underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>;
  return (
    <div className="mx-auto max-w-3xl px-4">
      <header className="mb-4 pt-2"><Wordmark className="text-[22px]" /></header>
      <article className="rounded-2xl border border-line bg-white p-5 shadow-[var(--shadow)] sm:p-8">
        <h1 className="text-[24px] font-bold tracking-tight text-ink sm:text-[28px]">Privacy policy</h1>
        <p className="mt-1 text-[13px] text-ink-soft">Last updated {UPDATED}</p>
        <p className="mt-4 text-[14px] leading-relaxed text-ink">
          Quikpair ERP is billing, order and stock software for shops, run by <b>Quikpair</b>. It is used through our website,
          the Quikpair ERP Android app and the Quikpair ERP desktop app. This policy explains what data we hold, why, and the
          choices you have. Questions: {mail}.
        </p>

        <Section title="Who this covers">
          <p>Quikpair ERP is used by businesses (our customers) and the staff they add. Each business decides what it records —
            for example its own customers and suppliers — and is responsible for that data. We store and process it on the
            business&apos;s behalf, only to run the service for it.</p>
        </Section>

        <Section title="What we collect">
          <ul className="list-disc space-y-1.5 pl-5">
            <li><b>Account details</b> of the business and its staff: name, username, email address, phone number, role and the
              branches they work in.</li>
            <li><b>Business records</b> the business enters: products and prices, bills, orders, payments, stock, purchases,
              expenses, and the names, phone numbers, addresses and tax numbers (such as GSTIN) of its customers and suppliers.</li>
            <li><b>Sign-in and device data</b>: cookies that keep you signed in, and for shop PCs and tablets registered to a
              business, a device name and when it was last seen.</li>
            <li><b>Server logs</b>: IP address, time and the page or action requested, kept for security and to fix problems.</li>
          </ul>
          <p><b>Android app.</b> Besides internet access, the app uses these only for the features that need them, and Android asks
            you first where it requires that:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><b>Camera</b>: to scan barcodes and IMEI numbers, and to take the photos and videos you add to a record. The app
              does not use the microphone.</li>
            <li><b>Bluetooth</b>: to print on a receipt or kitchen printer you have paired.</li>
            <li><b>Location</b>: for the optional field-sales screens described below.</li>
          </ul>
          <p>The app does not read your contacts, and it gets a photo or file from your device only when you choose one to upload.</p>
          <p><b>Location.</b> On the website and in the Android app, the optional field-sales screens can use your location while you
            have them open, and only if you allow it. They show nearby customers, and can save the position with a customer, a
            visit or a sale. Maps, place search and driving routes come from OpenStreetMap and OSRM, which receive the places
            shown or searched.</p>
          <p>We do not show ads, we do not use third-party analytics or advertising trackers, and we do not sell data.</p>
        </Section>

        <Section title="How we use it">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>To provide the service: sign you in, save and show your records, print and share bills, and keep your devices in sync.</li>
            <li>To keep accounts secure, prevent misuse and investigate problems.</li>
            <li>To support you when you contact us, and to tell you about changes to the service.</li>
            <li>To meet legal obligations, such as keeping tax records.</li>
          </ul>
        </Section>

        <Section title="Where it is stored and who can see it">
          <p>Data is stored in databases run by Supabase (in India, Mumbai region) and on servers we operate, and is delivered through
            Cloudflare. These providers handle data only to run the service for us. A shop that uses the desktop app also keeps a
            copy of its data on its own PC.</p>
          <p>Inside a business, staff see only what their role allows. Quikpair staff access a business&apos;s data only to
            support it or to keep the service running, and such access is logged.</p>
          <p>We share data with others only when a business chooses to (for example by sending a bill or statement link on
            WhatsApp) or when the law requires it.</p>
        </Section>

        <Section title="Google Drive backups">
          <p>A shop that uses the desktop app can choose to copy its backups to its own Google Drive. If it does, the app asks
            Google for permission to see and change <b>only the files the app itself creates</b>; it can&apos;t see anything else in
            that Drive.</p>
          <p>The app uses this only to save, list, read back and delete its backup files, and to show the account&apos;s email address
            and free space. The sign-in is kept encrypted on the shop&apos;s own PC and is not sent to us, and neither are the backup files.
            The shop can end the access at any time by removing Google Drive in Settings › Backups, or in its Google account.</p>
          <p>A business that uses the website can also choose to copy its backups to a Google Drive, with the same permission.
            Our server then saves, lists, reads back and deletes those backup files, and keeps the sign-in encrypted. It can be
            disconnected in Settings › Backups or in the Google account.</p>
          <p>Our use of information received from Google APIs follows the{" "}
            <a className="font-semibold text-brand underline" href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>,
            including the Limited Use requirements.</p>
        </Section>

        <Section title="Videos and YouTube">
          <p>A business can record short videos of an item it takes in or hands back (for example a phone left for repair) and
            attach them to that record. Depending on its settings they are kept in our file storage or on YouTube. For YouTube,
            Quikpair ERP uses <b>YouTube API Services</b>, and the{" "}
            <a className="font-semibold text-brand underline" href="https://www.youtube.com/t/terms">YouTube Terms of Service</a> and the{" "}
            <a className="font-semibold text-brand underline" href="https://policies.google.com/privacy">Google Privacy Policy</a> apply.</p>
          <p><b>What we access.</b> When a business connects its own YouTube channel, we receive the channel&apos;s ID and name and a
            sign-in token. We read the status and length of a video we uploaded, to check that it arrived. We don&apos;t read the
            channel&apos;s other videos, comments, subscribers or watch history.</p>
          <p><b>What we do with it.</b> We upload only the videos staff record or choose in the app, as <b>unlisted</b>, and delete a
            video from YouTube when staff delete it in the app. The title holds the business name, the record number and the
            item. If a business doesn&apos;t connect its own channel, its videos go to Quikpair&apos;s channel, also unlisted. Anyone who
            has the link to an unlisted video can watch it. The business chooses which videos its customer sees on the tracking page.</p>
          <p><b>What we keep and share.</b> We keep the channel&apos;s ID and name, the token (encrypted), and the ID and length of each
            video. We don&apos;t sell this data, use it for advertising, or give it to anyone except the providers that run the
            service for us.</p>
          <p><b>Ending the access.</b> Disconnect the channel in Settings › Video evidence: we delete the token, channel ID and name
            at once and ask Google to end the access. You can also remove it in your{" "}
            <a className="font-semibold text-brand underline" href="https://myaccount.google.com/permissions">Google account&apos;s permissions</a>. Videos already on your
            channel stay there until you delete them. To have other YouTube data we hold deleted, email {mail}; we do it
            within 7 days.</p>
          <p>Our use of information received from Google APIs follows the{" "}
            <a className="font-semibold text-brand underline" href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>,
            including the Limited Use requirements.</p>
        </Section>

        <Section title="Security">
          <p>All data travels over encrypted connections (HTTPS). Passwords are never stored in readable form. Access is controlled
            by roles and permissions, and important actions are recorded in an audit log.</p>
        </Section>

        <Section title="How long we keep data">
          <p>We keep a business&apos;s data while its account is active. When a business closes its account, we delete its data
            within <b>30 days</b>, except records the law requires us to keep for longer (for example tax invoices).</p>
        </Section>

        <Section title="Your choices and deleting your account">
          <p>Staff can ask their business&apos;s administrator to correct or remove their details. A business can export its
            records, and can ask us to close its account and delete its data.</p>
          <p>To ask for a copy of your data, a correction, or deletion of your account and data, email {mail} from the email
            address on the account. We complete deletion within 30 days.</p>
        </Section>

        <Section title="Children">
          <p>Quikpair ERP is a business tool and is not meant for anyone under 18.</p>
        </Section>

        <Section title="Changes to this policy">
          <p>If we change this policy, we will update this page and the date at the top. For important changes we will also
            tell business administrators by email or in the app.</p>
        </Section>

        <p className="mt-8 border-t border-line-soft pt-4 text-[13px] text-ink-soft">Quikpair · {mail}</p>
      </article>
    </div>
  );
}
