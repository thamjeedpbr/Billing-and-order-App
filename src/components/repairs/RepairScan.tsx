"use client";
import { useRouter } from "next/navigation";
import { CameraScan } from "@/components/shared/CameraScan";

/** Repairs list: scan a job card, an IMEI or a serial number and search for it. `base` is the list's link without a search. */
export function RepairScan({ base }: { base: string }) {
  const router = useRouter();
  return <span className="max-sm:hidden"><CameraScan label="Scan" onScan={(x) => router.push(`${base}${base.includes("?") ? "&" : "?"}q=${encodeURIComponent(x)}`)} /></span>;
}
