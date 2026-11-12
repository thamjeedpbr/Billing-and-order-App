import { Badge } from "@/components/ui";
import { REPAIR_STATUS_LABEL } from "@/lib/services/repair-settings";

/** Status pill for a repair job: ready = filled blue, waiting = outlined, closed = grey, cancelled = red. */
export function RepairStatusPill({ status, labels }: { status: string; labels?: Record<string, string> }) {
  const tone = status === "ready" ? "blue" : status === "delivered" ? "green" : status === "cancelled" || status === "returned_unrepaired" ? "red" : status === "received" ? "neutral" : "amber";
  return <Badge tone={tone}>{labels?.[status] ?? REPAIR_STATUS_LABEL[status] ?? status}</Badge>;
}


export const deviceName = (j: { brand: string | null; model: string | null; colour?: string | null }) => [j.brand, j.model].filter(Boolean).join(" ") + (j.colour ? ` · ${j.colour}` : "") || "Device";
