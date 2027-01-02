"use client";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui";

/** Sales agent filter in the URL (`agent` = a staff member's id), used by the sales list. */
export function AgentFilter({ value, agents, baseHref }: { value: string; agents: Array<{ id: number; name: string }>; /** the current URL without `agent` */ baseHref: string; /** what the phone filter sheet calls it */ "aria-label"?: string }) {
  const router = useRouter();
  const href = (a: string) => (a ? `${baseHref}${baseHref.includes("?") ? "&" : "?"}agent=${encodeURIComponent(a)}` : baseHref);
  return (
    <Select name="agent" key={value} aria-label="Sales agent" defaultValue={value} onChange={(e) => { if (!e.target.closest(".phone-filters")) router.push(href(e.target.value)); /* the phone filter sheet applies it with the others */ }} className="!w-44">
      <option value="">Every agent</option>
      {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
    </Select>
  );
}
