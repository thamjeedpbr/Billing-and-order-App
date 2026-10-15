import { Badge } from "@/components/ui";
import type { SubState } from "@/lib/platform/subscription";

const TONE: Record<SubState, "neutral" | "green" | "amber" | "red" | "blue"> = { unmanaged: "neutral", trial: "blue", active: "green", past_due: "amber", expired: "red", suspended: "red", cancelled: "red" };
const LABEL: Record<SubState, string> = { unmanaged: "no plan", trial: "trial", active: "active", past_due: "past due", expired: "expired · read-only", suspended: "suspended", cancelled: "cancelled" };
export const SubBadge = ({ state }: { state: SubState }) => <Badge tone={TONE[state]}>{LABEL[state]}</Badge>;
