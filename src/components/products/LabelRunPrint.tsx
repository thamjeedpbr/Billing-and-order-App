"use client";
import { useEffect, useState } from "react";
import { labelRunSchema, labelRunStorageKey, type LabelRun } from "@/lib/labels";
import { LabelSheet } from "./LabelSheet";
import { AutoPrint } from "@/app/(print)/print/reports/[slug]/print";

/**
 * The print tab of a label run: it draws exactly what the label screen previewed — the rows and the template as they
 * were on screen (unsaved changes included), handed over in this browser's storage under `id`.
 */
export function LabelRunPrint({ id, shop, sym }: { id: string; shop: string; sym: string }) {
  const [run, setRun] = useState<LabelRun | null | "missing">(null);
  useEffect(() => {
    let found: LabelRun | "missing" = "missing";
    try {
      const r = labelRunSchema.safeParse(JSON.parse(localStorage.getItem(labelRunStorageKey(id)) ?? "null"));
      if (r.success) found = r.data;
    } catch { /* storage blocked */ }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads this browser's storage once on mount (the server cannot know it)
    setRun(found);
  }, [id]);
  if (run === null) return <p className="p-6 text-center text-[13px]">Getting the labels ready…</p>;
  if (run === "missing" || !run.items.some((i) => i.qty > 0)) return <div className="mx-auto max-w-md rounded bg-white p-6 text-center text-[13px]">These labels are no longer here. Go back to Products › Print labels and press Print again.</div>;
  return (<>
    <LabelSheet items={run.items} t={run.template} ctx={{ shop, sym }} />
    <AutoPrint />
  </>);
}
