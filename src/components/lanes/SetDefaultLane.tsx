"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { setDefaultLane } from "@/lib/services/lanes";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";

/** A rep's own default round: what the dashboard and a new sale open on. One per person; tapping it again clears it. */
export function SetDefaultLane({ laneId, isDefault }: { laneId: number; isDefault: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant={isDefault ? "primary" : "secondary"}
      disabled={pending}
      onClick={() => start(async () => {
        const r = await setDefaultLane({ laneId });
        if (r.ok) { toast(r.data.defaultLaneId ? "This is now your default round" : "No default round"); router.refresh(); }
        else toast(r.error.message, "error");
      })}
    >
      {isDefault ? "★ My default" : "☆ Make my default"}
    </Button>
  );
}
