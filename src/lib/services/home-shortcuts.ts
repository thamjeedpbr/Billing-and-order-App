import "server-only";
import { sql } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { DEFAULT_HOME_SHORTCUTS, homeShortcutsSchema } from "@/lib/home-shortcuts";
import type { Tx } from "./stock";

/** Settings › Home shortcuts (lib/home-shortcuts.ts). The standard set is stored empty, so it follows future defaults. */
export async function saveHomeShortcuts(tx: Tx, session: Session, input: { shortcuts: string[] }) {
  const { shortcuts } = homeShortcutsSchema.parse(input);
  const store = shortcuts.join("\n") === DEFAULT_HOME_SHORTCUTS.join("\n") ? [] : shortcuts;
  const bid = session.business!.id;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{homeShortcuts}', ${JSON.stringify(store)}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "home_shortcuts", entityId: bid, action: "updated", changes: { shortcuts } });
  return { shortcuts };
}
