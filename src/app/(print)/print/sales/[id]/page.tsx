import { redirect } from "next/navigation";

/** Moved to /print/doc/sale/[id] (docs/33 P0). Kept so old links, bookmarks and the desktop app's print windows work. */
export default async function OldSalePrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const x of [v].flat()) if (x != null) q.append(k, x);
  redirect(`/print/doc/sale/${encodeURIComponent(id)}${q.size ? `?${q}` : ""}`);
}
