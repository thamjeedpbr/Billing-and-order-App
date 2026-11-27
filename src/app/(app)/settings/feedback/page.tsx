import { and, eq, isNull } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { PageHeader } from "@/components/ui";
import { feedbackSettings } from "@/lib/services/feedback-config";
import { waEventOn } from "@/lib/services/whatsapp-settings";
import { FeedbackSettingsForm } from "@/components/feedback/FeedbackSettingsForm";

/** Settings › Feedback (docs/30 §3, mock-up B3). Stored in businesses.settings.feedback. */
export default async function FeedbackSettingsPage() {
  const session = await requirePermission("feedback.settings");
  const db = await getDb();
  const users = await db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users)
    .where(and(eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt))).orderBy(s.users.firstName);
  const settings = session.business!.settings as Record<string, unknown>;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Feedback settings" subtitle="When customers are asked to rate you, what they are asked, and who calls back a low rating" />
      <FeedbackSettingsForm initial={feedbackSettings(settings)} users={users.map((u) => ({ id: u.id, name: `${u.first} ${u.last ?? ""}`.trim() }))} waAuto={waEventOn(settings, "feedback_request")} />
    </div>
  );
}
