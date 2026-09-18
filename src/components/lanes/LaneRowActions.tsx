"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { deleteLane } from "@/lib/services/lanes";
import { startTrip } from "@/lib/services/trips";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { toast } from "@/components/ui/toast";

export function LaneRowActions({ id, name, openTripId, can }: {
  id: number; name: string; openTripId: number | null;
  can: { create: boolean; edit: boolean; del: boolean; start: boolean; report: boolean };
}) {
  const router = useRouter();
  const [, start] = useTransition();

  const items: RowAction[] = [
    // Starting a run the rep already has open just reopens it — the service returns the live trip rather than a rival.
    ...(can.start ? [openTripId
      ? { kind: "link", icon: "truck", title: "Resume the trip running on this lane", href: `/lanes/trips/${openTripId}`, tone: "green" } as const
      : {
        kind: "action", icon: "truck", title: "Start a trip on this lane", tone: "green",
        run: async () => {
          const r = await startTrip({ laneId: id, vanLocationId: null, notes: null });
          if (r.ok) start(() => router.push(`/lanes/trips/${r.data.id}`));
          return r;
        },
      } as const] : []),
    { kind: "link", icon: "eye", title: "Open the lane", href: `/lanes/${id}` },
    ...(can.report ? [{ kind: "link", icon: "chart", title: "Lane report", href: `/reports/lanes?laneIds=${id}`, tone: "brand" } as const] : []),
    ...(can.edit ? [{ kind: "link", icon: "pencil", title: "Edit stops, reps and details", href: `/lanes/${id}/edit` } as const] : []),
    ...(can.del ? [{
      kind: "action", icon: "ban", title: "Delete", tone: "red",
      confirm: { title: "Delete lane", message: `Delete "${name}"? Past trips, sales and collections keep their data — only the round itself goes.`, label: "Delete" },
      run: () => deleteLane({ id }), done: "Lane deleted",
    } as const] : []),
  ];
  return <RowActions items={items} />;
}

/** "Start round" as a full button, for the lane page's toolbar. */
export function StartTripButton({ laneId, openTripId }: { laneId: number; openTripId: number | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (openTripId) {
    return <a href={`/lanes/trips/${openTripId}`} className="inline-flex h-[30px] items-center gap-1.5 rounded-md border border-[#166534] bg-accent px-3 text-[13px] font-semibold text-white hover:bg-[#166534]">Resume round</a>;
  }
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => start(async () => {
        const r = await startTrip({ laneId, vanLocationId: null, notes: null });
        if (r.ok) router.push(`/lanes/trips/${r.data.id}`);
        else toast(r.error.message, "error");
      })}
      className="inline-flex h-[30px] items-center gap-1.5 rounded-md border border-[#166534] bg-accent px-3 text-[13px] font-semibold text-white hover:bg-[#166534] disabled:opacity-50"
    >
      {pending ? "Starting…" : "Start round"}
    </button>
  );
}
