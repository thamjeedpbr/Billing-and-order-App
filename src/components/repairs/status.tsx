import { Badge } from "@/components/ui";
import { DEFAULT_ITEM_TYPES } from "@/lib/services/repair-items";
import { REPAIR_STATUS_LABEL } from "@/lib/services/repair-settings";

/** Status pill for a repair job: ready = filled blue, waiting = outlined, closed = grey, cancelled = red. */
export function RepairStatusPill({ status, labels }: { status: string; labels?: Record<string, string> }) {
  const tone = status === "ready" ? "blue" : status === "delivered" ? "green" : status === "cancelled" || status === "returned_unrepaired" ? "red" : status === "received" ? "neutral" : "amber";
  return <Badge tone={tone}>{labels?.[status] ?? REPAIR_STATUS_LABEL[status] ?? status}</Badge>;
}


/** "Maruti Swift · Red"; a job without brand and model shows what kind of item it is. */
export const deviceName = (j: { brand: string | null; model: string | null; colour?: string | null; deviceType?: string | null }) => [j.brand, j.model].filter(Boolean).join(" ") + (j.colour ? ` · ${j.colour}` : "") || DEFAULT_ITEM_TYPES.find((t) => t.key === j.deviceType)?.label || "Item";
