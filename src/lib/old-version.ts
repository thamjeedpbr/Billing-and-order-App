import { unstable_isUnrecognizedActionError as isUnrecognized } from "next/navigation";

/** The server was updated while this screen stayed open: it refuses what the old screen sends, and only a reload helps. */
export const OLD_VERSION = "The app was updated. Reload this screen, then try again.";
export const OLD_VERSION_EVENT = "app:old-version";

/** Was a failed call refused for that reason? If so the "New version — Reload" notice comes up too (NewVersionNotice). */
export function isOldVersion(e: unknown): boolean {
  if (!isUnrecognized(e)) return false;
  window.dispatchEvent(new Event(OLD_VERSION_EVENT));
  return true;
}
