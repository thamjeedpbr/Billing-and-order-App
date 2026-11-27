import type { VideoView } from "@/lib/services/video";
import { youtubeEmbed } from "@/lib/services/video-config";

/** Videos the shop chose to show on the customer's page (docs/30 §4): youtube-nocookie or the stored file. */
export function CustomerVideos({ videos }: { videos: VideoView[] }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="font-semibold">Videos of your device</div>
      {videos.map((v) => (
        <figure key={v.id} className="overflow-hidden rounded-xl border border-[#e5e7eb]">
          {v.youtubeId
            ? <iframe className="aspect-video w-full" src={youtubeEmbed(v.youtubeId)} title={v.stageLabel} allow="encrypted-media; picture-in-picture" allowFullScreen loading="lazy" />
            : v.url ? <video className="w-full" src={v.url} controls playsInline preload="metadata" /> : null}
          <figcaption className="px-3 py-1.5 text-[12.5px] text-[#6b7280]">{v.stageLabel}</figcaption>
        </figure>
      ))}
    </div>
  );
}
