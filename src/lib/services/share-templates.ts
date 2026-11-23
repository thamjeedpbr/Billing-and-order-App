import "server-only";
import { sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { SHARE_DEFAULTS, SHARE_KINDS, shareTemplatesSchema, type ShareTemplates } from "@/lib/share-templates";
import type { Tx } from "./stock";
import { logEvent } from "@/lib/db/log";

/** Settings › Share messages (lib/share-templates.ts). A template equal to the default is stored blank (follows future defaults). */
export async function saveShareTemplates(tx: Tx, session: Session, input: ShareTemplates) {
  const v = shareTemplatesSchema.parse(input);
  const store = Object.fromEntries(SHARE_KINDS.map((k) => [k, v[k] === SHARE_DEFAULTS[k] ? "" : v[k]]));
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{shareTemplates}', ${JSON.stringify(store)}::jsonb), updated_at = now() where id = ${session.business!.id}`);
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "share_templates", entityId: session.business!.id, action: "updated", changes: store });
  return v;
}
