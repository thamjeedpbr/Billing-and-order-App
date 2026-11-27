import { can, actorName, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { VideoEntity } from "@/lib/db/schema/video";
import { listVideos, youtubeCreds } from "@/lib/services/video";
import { videoSettings } from "@/lib/services/video-config";
import { platformSettings } from "@/lib/platform-settings";
import { VideoEvidence } from "./VideoEvidence";

/** Video evidence card on a record's page (docs/30 §4). Nothing when the module is off, the kind is off or the user can't see videos. */
export async function VideoSlot({ session, entity, entityId, subject, defaultStage }: { session: Session; entity: VideoEntity; entityId: number; subject: string; defaultStage?: string }) {
  if (!session.business?.enabledModules?.video_evidence || !can(session, "video_evidence.view")) return null;
  const v = videoSettings(session.business.settings as Record<string, unknown>);
  if (!v.entities[entity]) return null;
  const [list, creds, p] = await Promise.all([listVideos(await getDb(), session, entity, entityId), youtubeCreds(session.business, v).catch(() => null), platformSettings(["video.max_minutes"])]);
  const maxMinutes = creds?.channel === "platform" ? Math.min(v.maxMinutes, Math.max(1, Number(p["video.max_minutes"]) || 5)) : v.maxMinutes;
  return (
    <VideoEvidence entity={entity} entityId={entityId} initial={list} defaultStage={defaultStage}
      ctx={{ shop: session.business.name, subject, staff: actorName(session), maxMinutes, showDefault: v.showCustomerDefault, provider: creds ? "youtube" : "storage", channelTitle: creds?.channel === "own" ? v.own.channelTitle : null }}
      perms={{ record: can(session, "video_evidence.record"), share: can(session, "video_evidence.share"), del: can(session, "video_evidence.delete") }} />
  );
}
