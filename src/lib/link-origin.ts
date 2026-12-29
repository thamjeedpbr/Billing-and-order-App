import "server-only";
import { headers } from "next/headers";
import { publicLinkOrigin } from "./public-origin";

/** Where a customer link or QR printed by this request points: the website, else the address this request came to. */
export async function linkOrigin(): Promise<string> {
  const own = publicLinkOrigin();
  if (own) return own;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? ""}`;
}
