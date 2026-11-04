import type { SubState } from "@/lib/platform/subscription";
import { StatusPill } from "./ui";

/** Kept for older imports: a business's plan standing as one pill (see StatusPill). */
export const SubBadge = ({ state }: { state: SubState }) => <StatusPill state={state} />;
