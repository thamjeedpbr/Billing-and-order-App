import { requirePermission } from "@/lib/auth/session";
import { Alert, Card, PageHeader } from "@/components/ui";
import { downloadBase, latestRelease } from "@/lib/desktop/releases";
import { fmtDate } from "@/lib/format";

/** Settings › Desktop app: download the Windows / Mac installer of the latest release (docs/18 §Releasing). */
export const dynamic = "force-dynamic";
const mb = (n: number) => `${Math.round(n / 1048576)} MB`;

export default async function DesktopAppPage() {
  await requirePermission("settings.business");
  const base = downloadBase();
  const r = await latestRelease();
  const btn = "inline-flex h-10 items-center gap-2 rounded-md bg-brand px-4 text-[13.5px] font-semibold text-white hover:opacity-90";
  return (
    <div>
      <PageHeader title="Desktop app" subtitle="Install on the shop's Windows or Mac computers — works without internet (Settings › Business › Setup)" />
      {!base ? <Alert tone="info">Downloads are not set up yet: the desktop release storage (DESKTOP_DOWNLOAD_URL) is not configured.</Alert>
        : !r ? <Alert tone="info">No desktop release has been published yet.</Alert>
        : (
          <div className="grid gap-3 lg:grid-cols-2">
            <Card className="flex flex-col gap-3">
              <div>
                <h2 className="font-bold">Version {r.version}</h2>
                <p className="text-[12px] text-ink-soft">Released {fmtDate(r.date)}. Installed copies update themselves{r.signed.mac ? "" : " (Windows; on Mac download the new version until the Mac app is signed)"}.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {r.windows && <a className={btn} href={`${base}/${encodeURIComponent(r.windows.file)}`}>⬇ Download for Windows <span className="text-[11.5px] font-normal opacity-80">{mb(r.windows.size)}</span></a>}
                {r.mac && <a className={btn} href={`${base}/${encodeURIComponent(r.mac.file)}`}>⬇ Download for Mac <span className="text-[11.5px] font-normal opacity-80">{mb(r.mac.size)}</span></a>}
              </div>
              {r.notes && <div><div className="mb-1 text-[12px] font-semibold">What&apos;s new</div><p className="whitespace-pre-wrap text-[12.5px] text-ink-soft">{r.notes}</p></div>}
            </Card>
            <Card className="flex flex-col gap-2 text-[12.5px]">
              <h2 className="font-bold">Installing</h2>
              <p><b>Windows:</b> run the downloaded file and follow the steps.{!r.signed.windows && <> If Windows shows &ldquo;Windows protected your PC&rdquo;, click <b>More info → Run anyway</b> (the app is not code-signed yet).</>}</p>
              <p><b>Mac:</b> open the .dmg and drag the app to Applications.{!r.signed.mac && <> The first time, <b>right-click the app → Open → Open</b> (it is not signed by Apple yet).</>}</p>
              <p>On first start choose <b>Run the shop on this PC</b> (works offline) or <b>Open the website</b>.</p>
            </Card>
          </div>
        )}
    </div>
  );
}
