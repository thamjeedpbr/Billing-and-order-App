import { can, type Session } from "@/lib/auth/session";

/** Why this signed-in user may not connect an AI app right now (null = they may). Shared by the page and the action. */
export function consentBlocker(session: Session): string | null {
  if (session.user.isSuperAdmin || !session.business) return "Platform admins can't connect AI assistants. Sign in as a user of a business.";
  if (session.impersonatedBy) return "You're using “Log in as”. Go back to Super admin and sign in as yourself to connect an assistant.";
  if (!session.business.enabledModules?.ai) return "AI assistants are switched off for this business. An admin can switch them on in Settings › Business.";
  if (!can(session, "ai.connect")) return "Your role may not connect AI assistants (permission ai.connect). An admin can grant it in Settings › Roles.";
  return null;
}
