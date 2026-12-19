import { headers } from "next/headers";
import { latestRelease, PLAY, playListed, releasesPage } from "@/lib/desktop/releases";
import { Wordmark } from "@/components/brand/Logo";

/**
 * Public download page (no login): the newest Windows / Mac installer and Android tablet app from the releases repo (docs/18 §Releasing), how to
 * install it, and what changed. /download/windows, /download/mac and /download/android are short links straight to the newest file.
 * The visitor's own system is shown first. The Android card leads with Google Play: the store badge once the listing is
 * public, the closed-test steps before that (playListed asks Play).
 */
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Download Quikpair ERP for Windows, Mac and Android",
  description: "Download Quikpair ERP: the offline-capable POS and ERP desktop app for Windows and Mac, plus the Android tablet app. Keeps billing when the internet drops.",
  alternates: { canonical: "https://erp.quikpair.com/download" },
};

const mb = (n: number) => `${Math.round(n / 1048576)} MB`;
const day = (iso: string) => new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(iso));

export default async function DownloadPage() {
  const [r, h, listed] = await Promise.all([latestRelease(), headers(), playListed()]);
  const ua = h.get("user-agent") ?? "";
  const macFirst = /Macintosh|Mac OS X/.test(ua) && !/iPhone|iPad/.test(ua);
  const androidFirst = /Android/.test(ua);
  const apple = /iPhone|iPad/.test(ua);

  const cards = [
    { key: "windows", name: "Windows", note: "Windows 10 or 11, 64-bit", file: r?.windows ?? null,
      steps: ["Open the downloaded setup file.", <>If Windows says <i>Windows protected your PC</i>, choose <b>More info → Run anyway</b>.</>, "Follow the steps. The app is added to the Start menu and the desktop."],
      update: "Updates install themselves." },
    { key: "mac", name: "Mac", note: "Apple Silicon (M1 and later)", file: r?.mac ?? null,
      steps: ["Open the .dmg and drag Quikpair ERP into Applications.", <>The first time only: <b>right-click</b> the app → <b>Open</b> → <b>Open</b>.</>],
      update: "To update, download the new version and replace the app." },
    { key: "android", name: "Android tablet", note: "Android 8 or later — for counters and waiters", file: r?.android ?? null,
      steps: ["Open the download on the tablet (Chrome → Downloads).", <>If Android asks, allow <b>Install unknown apps</b> for Chrome, then tap <b>Install</b>.</>, "Open Quikpair ERP and sign in. With a shop PC set, it switches to it when the internet drops."],
      update: "To update, download and install the new version over the old one — nothing is lost." },
  ];
  if (macFirst) cards.unshift(cards.splice(1, 1)[0]!);
  if (androidFirst) cards.unshift(cards.splice(cards.findIndex((c) => c.key === "android"), 1)[0]!);

  return (
    <div className="mx-auto max-w-5xl px-4">
      <header className="mb-4 pt-2"><Wordmark className="text-[22px]" /></header>
      <section className="rounded-2xl border border-line bg-white p-5 shadow-[var(--shadow)] sm:p-7">
        <h1 className="text-[24px] font-bold tracking-tight text-ink sm:text-[28px]">Download the app</h1>
        <p className="mt-1 text-[13.5px] text-ink-soft">For the shop counter and tablets: keeps billing when the internet is down; on a PC it also prints receipts without a dialog and reads the weighing scale.</p>
        {r && <p className="mt-2 text-[12.5px] text-ink-soft">Version <b className="text-ink">{r.version}</b>{r.date && <> · released {day(r.date)}</>}</p>}
        {apple && <p className="mt-3 rounded-lg bg-brand-soft px-3 py-2 text-[12.5px] text-ink">There is no iPhone / iPad app: open the website in Safari instead.</p>}

        {!r ? (
          <p className="mt-5 rounded-lg border border-line-soft bg-[#f8fafc] px-4 py-3 text-[13px] text-ink">
            The download could not be loaded right now. Every version is on <a className="font-semibold text-brand underline" href={releasesPage()}>the releases page</a>.
          </p>
        ) : (
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((c, i) => (
              <div key={c.key} className={`flex flex-col gap-3 rounded-xl border p-4 ${i === 0 ? "border-brand/40 bg-brand-soft/40" : "border-line-soft"}`}>
                <div>
                  <h2 className="text-[16px] font-bold text-ink">{c.name}</h2>
                  <p className="text-[12px] text-ink-soft">{c.note}</p>
                </div>
                {c.key === "android" && (listed ? (
                  <a href={PLAY.store} target="_blank" rel="noopener" aria-label="Get it on Google Play" className="-my-1 self-start">
                    {/* Google's own badge (brand rules: use it as supplied); the generator's hotlink, no copy kept here */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png" alt="Get it on Google Play" width={180} height={70} className="h-[60px] w-auto" />
                  </a>
                ) : (
                  <div className="rounded-lg border border-line-soft bg-white px-3 py-2.5 text-[12.5px] text-ink">
                    <div className="flex items-center gap-2 font-semibold"><span aria-hidden className="text-[15px]">▶</span>Google Play <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand">testing now</span></div>
                    <ol className="mt-1.5 list-decimal space-y-0.5 pl-5">
                      <li><a className="font-semibold text-brand underline" href={PLAY.testersGroup} target="_blank" rel="noopener">Join the testers group</a> with the Google account on the tablet.</li>
                      <li><a className="font-semibold text-brand underline" href={PLAY.testing} target="_blank" rel="noopener">Open the Play test page</a> → <b>Become a tester</b> → install from Play.</li>
                    </ol>
                    <p className="mt-1.5 text-[11.5px] text-ink-soft">Or use the download below. Pick one: to switch between them, uninstall the app first.</p>
                  </div>
                ))}
                {c.file ? (
                  <a href={`/download/${c.key}`} aria-label={`Download for ${c.name}`} className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-brand px-4 text-[14px] font-semibold text-white hover:bg-brand-2">
                    ⬇ Download <span className="text-[12px] font-normal opacity-80">{mb(c.file.size)}</span>
                  </a>
                ) : <p className="text-[12.5px] text-ink-soft">Not in this version yet.</p>}
                <ol className="list-decimal space-y-1 pl-5 text-[12.5px] text-ink">{c.steps.map((s, j) => <li key={j}>{s}</li>)}</ol>
                <p className="text-[12px] text-ink-soft">{c.update}</p>
              </div>
            ))}
          </div>
        )}

        <div className="mt-5 text-[12.5px] text-ink">
          <b>First start:</b> choose <b>Run the shop on this PC</b> (works without internet; other devices in the shop open it over Wi-Fi) or <b>Open the website</b>.
        </div>
        {r?.notes && (
          <details className="mt-4 text-[12.5px]">
            <summary className="cursor-pointer font-semibold text-ink">What changed in {r.version}</summary>
            <p className="mt-2 whitespace-pre-wrap text-ink-soft">{r.notes}</p>
          </details>
        )}
        <p className="mt-4 text-[12px] text-ink-soft"><a className="underline" href={releasesPage()}>All versions</a></p>
      </section>
    </div>
  );
}
