import "server-only";
import { headers } from "next/headers";
import { companyLinkOrigin } from "./company-origin";

/** Where a customer link or QR printed by this request points: the company's own address or the website, else the address this request came to. */
export async function linkOrigin(businessId: number): Promise<string> {
  const own = await companyLinkOrigin(businessId);
  if (own) return own;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? ""}`;
}
