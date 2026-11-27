import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { publicVideoSettings, videoSettings } from "@/lib/services/video-config";
import { platformSettings } from "@/lib/platform-settings";
import { VideoSettingsForm } from "@/components/video/VideoSettingsForm";

/** Settings › Video evidence (docs/30 §4): where videos go, which records offer them, the shop's own YouTube channel. */
export default async function VideoSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("video_evidence.settings");
  const sp = await searchParams;
  const v = videoSettings(session.business!.settings as Record<string, unknown>);
  const p = await platformSettings(["youtube.client_id", "youtube.refresh_token", "video.max_minutes", "video.uploads_per_day"]);
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Video evidence settings" subtitle="Record the device on video at drop-off, buy, hand-over and return — kept on YouTube (unlisted) or here" />
      <VideoSettingsForm initial={publicVideoSettings(v)} platform={{ ready: !!(p["youtube.client_id"] && p["youtube.refresh_token"]), clientReady: !!p["youtube.client_id"], maxMinutes: Number(p["video.max_minutes"]) || 5, perDay: Number(p["video.uploads_per_day"]) || 20 }}
        message={typeof sp.video === "string" ? sp.video : null} />
    </div>
  );
}
