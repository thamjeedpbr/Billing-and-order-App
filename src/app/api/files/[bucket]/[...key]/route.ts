import { isDesktop } from "@/lib/runtime";

/** Desktop app: serve a stored file behind its signed, expiring link (lib/desktop/files.ts). 404 on the hosted app. */
export const dynamic = "force-dynamic";
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", pdf: "application/pdf", csv: "text/csv", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
export async function GET(req: Request, { params }: { params: Promise<{ bucket: string; key: string[] }> }) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const { bucket, key } = await params;
  const k = key.map(decodeURIComponent).join("/");
  const u = new URL(req.url);
  const { readSigned } = await import("@/lib/desktop/files");
  let body: Uint8Array | null = null;
  try { body = await readSigned(bucket, k, u.searchParams.get("exp"), u.searchParams.get("sig")); } catch { body = null; }
  if (!body) return new Response("not found", { status: 404 });
  const ext = k.split(".").pop()?.toLowerCase() ?? "";
  // SVG could carry script: send it as a download, never inline
  const headers: Record<string, string> = { "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" };
  if (ext === "svg" || !TYPES[ext]) headers["Content-Disposition"] = "attachment";
  return new Response(body as unknown as BodyInit, { headers });
}
