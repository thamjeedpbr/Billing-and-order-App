import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { feedbackFor } from "@/lib/services/feedback";
import type { FeedbackSource } from "@/lib/db/schema/feedback";
import { FeedbackChip } from "./FeedbackUI";

/** The rating / "Ask for feedback" on a record's header (docs/30 §3). Nothing when the module is off or the user can't see it. */
export async function FeedbackSlot({ session, source, sourceId, mobile, customer, walkIn }: { session: Session; source: FeedbackSource; sourceId: number; mobile?: string | null; customer?: string | null; walkIn?: boolean }) {
  if (!session.business?.enabledModules?.feedback) return null;
  const view = can(session, "feedback.view"), ask = can(session, "feedback.ask");
  if (!view && !ask) return null;
  const existing = await feedbackFor(await getDb(), session, source, sourceId);
  if (!existing && (walkIn || !ask)) return null;
  return <FeedbackChip source={source} sourceId={sourceId} existing={existing && { ...existing, rating: view ? existing.rating : null, answered: view && existing.answered }} mobile={mobile ?? null} canAsk={ask && !walkIn} customer={customer ?? null} />;
}
