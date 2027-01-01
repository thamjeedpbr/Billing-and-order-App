import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession, requirePermission, type Session } from "./session";

/** The page being opened, with its query: set by proxy.ts on every request, whatever the browser sent. */
export const PAGE_PATH_HEADER = "x-bo-page";

/**
 * Staff pages outside the app's own layout (print pages): signed out = the login page, then back to this page.
 * Actions and API routes keep requireSession / requirePermission, which answer "Please sign in."
 */
export async function pageSession(permission?: string): Promise<Session> {
  const session = await getSession();
  if (!session) {
    const path = (await headers()).get(PAGE_PATH_HEADER);
    redirect(path ? `/login?next=${encodeURIComponent(path)}` : "/login");
  }
  return permission ? requirePermission(permission) : session;
}
