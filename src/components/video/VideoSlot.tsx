import { can, actorName, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { VideoEntity } from "@/lib/db/schema/video";
import { limits, listVideos, sentToday, youtubeCreds } from "@/lib/services/video";
import { videoSettings } from "@/lib/services/video-config";
import { VideoEvidence } from "./VideoEvidence";

/** Video evidence card on a record's page (docs/30 §4). Nothing when the module is off, the kind is off or the user can't see videos. */
export async function VideoSlot({ session, entity, entityId, subject, defaultStage }: { session: Session; entity: VideoEntity; entityId: number; subject: string; defaultStage?: string }) {
  if (!session.business?.enabledModules?.video_evidence || !can(session, "video_evidence.view")) return null;
  const v = videoSettings(session.business.settings as Record<string, unknown>);
  if (!v.entities[entity]) return null;
  const db = await getDb();
  const [list, creds] = await Promise.all([listVideos(db, session, entity, entityId), youtubeCreds(session.business, v).catch(() => null)]);
  const provider = creds ? "youtube" as const : "storage" as const;
  const [lim, today] = await Promise.all([limits(v, creds?.channel ?? "storage"), sentToday(db, session.business.id, provider)]);
  return (
    <VideoEvidence entity={entity} entityId={entityId} initial={list} defaultStage={defaultStage}
      ctx={{ shop: session.business.name, subject, staff: actorName(session), maxMinutes: lim.maxMinutes, maxMb: creds ? null : v.storageMaxMb, left: Math.max(0, lim.perDay - today), scope: `${session.business.id}:${session.user.id}`, showDefault: v.showCustomerDefault, provider, channelTitle: creds?.channel === "own" ? v.own.channelTitle : null }}
      perms={{ record: can(session, "video_evidence.record"), share: can(session, "video_evidence.share"), del: can(session, "video_evidence.delete") }} />
  );
}
