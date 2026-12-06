import "server-only";

/**
 * The desktop app's published releases (docs/18 §Releasing). Every release is a GitHub Release (tag vX.Y.Z) of the public
 * releases repo (DESKTOP_RELEASES_REPO, default thamjeedpbr/Billing-App-Release) — the same place installed apps update
 * from. The Settings › Desktop app page reads the newest release (GitHub API, falling back to its update feeds
 * latest.yml / latest-mac.yml), so the buttons always give the newest version.
 * With DESKTOP_DOWNLOAD_URL set, the R2 copy's `desktop.json` manifest is read instead.
 * The Android tablet app (docs/23) is in the same release, as `Quikpair-ERP-<v>.apk` (`Billing-and-Orders-<v>.apk` up to 0.2.38).
 */
export type DesktopRelease = {
  version: string; date: string; notes: string | null; signed: { windows: boolean; mac: boolean };
  windows: { url: string; size: number } | null; mac: { url: string; size: number } | null;
  android: { url: string; size: number } | null;
};

type Manifest = Omit<DesktopRelease, "windows" | "mac" | "android"> & { windows: { file: string; size: number } | null; mac: { file: string; size: number } | null; android?: { file: string; size: number } | null };

export const downloadBase = () => (process.env.DESKTOP_DOWNLOAD_URL ?? "").replace(/\/+$/, "");
export const releasesRepo = () => process.env.DESKTOP_RELEASES_REPO || "thamjeedpbr/Billing-App-Release";
export const releasesPage = () => `https://github.com/${releasesRepo()}/releases`;

/** electron-builder's update feed (latest.yml / latest-mac.yml): the version, its date and each file with its size. */
export function parseFeed(yml: string): { version: string; date: string; files: { name: string; size: number }[] } | null {
  const version = /^version:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1];
  if (!version) return null;
  const date = /^releaseDate:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1] ?? "";
  const files = [...yml.matchAll(/-\s*url:\s*['"]?([^'"\s]+)['"]?\s*\n(?:\s+\w+:.*\n)*?\s+size:\s*(\d+)/g)].map((m) => ({ name: m[1]!, size: Number(m[2]) }));
  return { version, date, files };
}

const get = async (url: string, ms = 5000) => {
  const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(ms) }).catch(() => null);
  return r?.ok ? r : null;
};

async function fromR2(base: string): Promise<DesktopRelease | null> {
  const m = (await (await get(`${base}/desktop.json`))?.json()) as Manifest | undefined;
  if (!m) return null;
  const at = (f: { file: string; size: number } | null) => f && { url: `${base}/${encodeURIComponent(f.file)}`, size: f.size };
  return { ...m, windows: at(m.windows), mac: at(m.mac), android: at(m.android ?? null) };
}

type GhRelease = { tag_name: string; published_at: string; body: string | null; assets: { name: string; size: number; browser_download_url: string }[] };

// Mac comes as one installer per chip (…-mac-arm64.dmg / …-mac-x64.dmg); the page offers Apple silicon, the common one.
async function fromGitHub(repo: string): Promise<DesktopRelease | null> {
  // not code-signed yet: the page shows the first-open steps (docs/18 §Signing)
  const signed = { windows: false, mac: false };
  // one API call has everything; unauthenticated it allows 60 an hour per address, so the update feeds are the fallback
  const rel = (await (await get(`https://api.github.com/repos/${repo}/releases/latest`))?.json().catch(() => null)) as GhRelease | null;
  if (rel?.tag_name) {
    const file = (ext: string) => {
      const a = rel.assets.find((x) => x.name.endsWith(`-arm64${ext}`)) ?? rel.assets.find((x) => x.name.endsWith(ext));
      return a ? { url: a.browser_download_url, size: a.size } : null;
    };
    const notes = (rel.body ?? "").split(/^###\s*What changed\s*$/m)[1]?.trim() || null;
    return { version: rel.tag_name.replace(/^v/, ""), date: rel.published_at, notes, signed, windows: file(".exe"), mac: file(".dmg"), android: file(".apk") };
  }
  const latest = `https://github.com/${repo}/releases/latest/download`;
  const [win, mac] = await Promise.all(["latest.yml", "latest-mac.yml"].map(async (f) => parseFeed((await (await get(`${latest}/${f}`, 15000))?.text()) ?? "")));
  const newest = [win, mac].filter((x): x is NonNullable<typeof x> => x !== null).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!newest) return null;
  const file = (feed: typeof win, ext: string) => {
    const f = feed?.files.find((x) => x.name.endsWith(`-arm64${ext}`)) ?? feed?.files.find((x) => x.name.endsWith(ext));
    return f ? { url: `https://github.com/${repo}/releases/download/v${feed!.version}/${encodeURIComponent(f.name)}`, size: f.size } : null;
  };
  // the APK has no update feed: whether it is in that release is only known from the API answer above
  return { version: newest.version, date: newest.date, notes: null, signed, windows: file(win, ".exe"), mac: file(mac, ".dmg"), android: null };
}

// The public /download page is open to anyone and GitHub allows 60 unauthenticated API calls an hour, so the answer is
// kept for a few minutes per isolate (plain data, no I/O object — safe at module scope).
const TTL = 5 * 60_000;
let memo: { at: number; release: DesktopRelease } | null = null;

export async function latestRelease(): Promise<DesktopRelease | null> {
  const base = downloadBase();
  if (memo && Date.now() - memo.at < TTL) return memo.release;
  let release: DesktopRelease | null = null;
  try { release = base ? await fromR2(base) : await fromGitHub(releasesRepo()); } catch { /* none right now */ }
  if (release) memo = { at: Date.now(), release };
  return release ?? memo?.release ?? null;
}

/**
 * The Android app on Google Play (docs/23 §Google Play): Quikpair ERP, `com.quikpair.billing`. Until it reaches
 * production it is a closed test, and the store page answers 404 to anyone who is not a tester — so the download page
 * asks Play which it is and shows the store badge once the listing is public, the tester steps before that. Checked at
 * most every few hours per isolate (plain data at module scope, like the release above).
 */
export const PLAY_APP_ID = "com.quikpair.billing";
export const PLAY = {
  store: `https://play.google.com/store/apps/details?id=${PLAY_APP_ID}`,
  /** opt-in page of the closed test: "Become a tester", then install from Play */
  testing: `https://play.google.com/apps/testing/${PLAY_APP_ID}`,
  /** joining this group is what lets a Google account opt in to the closed test */
  testersGroup: "https://groups.google.com/g/adam-innovations-testers",
} as const;

const PLAY_TTL = 3 * 3600_000;
let playMemo: { at: number; listed: boolean } | null = null;

/** true = the store page is public; false = not yet (closed test) or Play could not be asked and nothing is known. */
export async function playListed(): Promise<boolean> {
  if (playMemo && Date.now() - playMemo.at < PLAY_TTL) return playMemo.listed;
  const r = await fetch(`${PLAY.store}&hl=en&gl=US`, { method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(3000) }).catch(() => null);
  // 200 = public, 404 = not public. Anything else (a consent redirect, an error) says nothing: keep the last answer.
  const listed = r?.status === 200 ? true : r?.status === 404 ? false : null;
  if (listed === null) return playMemo?.listed ?? false;
  playMemo = { at: Date.now(), listed };
  return listed;
}
