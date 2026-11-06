"use client";
import { useLinkStatus } from "next/link";

/** Inside a tab's <Link>: a small spinner while that tab loads, so a click is never left looking ignored. */
export function TabPending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null;
}
