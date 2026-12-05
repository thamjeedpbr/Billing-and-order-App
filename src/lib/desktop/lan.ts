import "server-only";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { isDesktop } from "@/lib/runtime";

/**
 * The shop-Wi-Fi side of a desktop hub (docs/18 §B2 LAN share): the addresses other devices open, when this PC shares
 * itself on the Wi-Fi (the server then listens on 0.0.0.0). Read at request time — the PC's address can change.
 */
export async function lanUrls(): Promise<string[]> {
  if (!isDesktop() || process.env.HOSTNAME !== "0.0.0.0") return [];
  return (await lanAddressList()).map((a) => `http://${a}:${process.env.PORT ?? "3017"}`);
}

/** This PC's addresses on the shop network: private IPv4 only (no link-local 169.254, no public / VPN ones), 192.168 first. */
export async function lanAddressList(): Promise<string[]> {
  return (await lanInterfaces()).map((a) => a.address);
}
export async function lanInterfaces(): Promise<Array<{ address: string; netmask: string; mac: string; iface: string }>> {
  const os = await import("node:os");
  return Object.entries(os.networkInterfaces())
    .flatMap(([iface, list]) => (list ?? []).map((a) => ({ ...a, iface })))
    .filter((a) => a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
    .sort((x, y) => Number(!x.address.startsWith("192.168.")) - Number(!y.address.startsWith("192.168.")))
    .map((a) => ({ address: a.address, netmask: a.netmask, mac: a.mac, iface: a.iface }));
}

/** The address to put in links and QR codes for other screens: a hub's Wi-Fi address, else the address in use. */
export async function shareOrigin(): Promise<string> {
  const lan = await lanUrls();
  if (lan[0]) return lan[0];
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  return `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https")}://${host}`;
}

/** A QR code as inline SVG (black on white, quiet zone included). */
export const qrSvg = (text: string) => QRCode.toString(text, { type: "svg", margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
