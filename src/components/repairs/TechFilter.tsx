"use client";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui";

/** Technician filter in the URL (`tech` = id | me | none), used by the repairs list and the board. */
export function TechFilter({ value, users, baseHref, allowAll = true }: { value: string; users: Array<{ id: number; name: string }>; /** the current URL without `tech` */ baseHref: string; allowAll?: boolean; /** what the phone filter sheet calls it */ "aria-label"?: string }) {
  const router = useRouter();
  const href = (t: string) => (t ? `${baseHref}${baseHref.includes("?") ? "&" : "?"}tech=${encodeURIComponent(t)}` : baseHref);
  return (
    <Select name="tech" key={value} aria-label="Technician" defaultValue={value} onChange={(e) => { if (!e.target.closest(".phone-filters")) router.push(href(e.target.value)); /* the phone filter sheet applies it with the others */ }} className="!w-48">
      {allowAll && <option value="">Every technician</option>}
      <option value="me">My jobs</option>
      <option value="none">Nobody yet</option>
      {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
    </Select>
  );
}
