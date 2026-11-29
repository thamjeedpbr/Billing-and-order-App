"use client";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui";

/** Attendance toolbar: show one location's staff (the month stays). */
export function LocationPick({ value, locations, month }: { value: number | null; locations: Array<{ id: number; name: string }>; month: string }) {
  const router = useRouter();
  return (
    <Select aria-label="Location" className="!h-8 !w-[180px]" value={value ?? ""} onChange={(e) => router.push(`/staff/attendance?${new URLSearchParams({ month, ...(e.target.value ? { loc: e.target.value } : {}) })}`)}>
      <option value="">All locations</option>
      {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </Select>
  );
}
