"use client";
import { useEffect, useState } from "react";
import { layersFor } from "@/lib/services/inventory";
import { Select } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

/** Batch (layer) dropdown for stock-out lines: FEFO auto or a specific batch. */
export function BatchPicker({ variationId, locationId, name, value, onChange }: { variationId: number; locationId: number | null; name: string; value: string; onChange: (v: string) => void }) {
  const tz = useTimeZone();
  const [layers, setLayers] = useState<Array<{ id: number; lotNumber: string | null; expiryDate: string | null; qty: string; unitCost: string | null }>>([]);
  useEffect(() => { let on = true; const load = async () => { const r = locationId ? await layersFor(variationId, locationId) : []; if (on) setLayers(r); }; void load(); return () => { on = false; }; }, [variationId, locationId]);
  const avail = layers.reduce((a, l) => a + Number(l.qty), 0);
  return (
    <div className="flex flex-col">
      <Select name={name} value={value} onChange={(e) => onChange(e.target.value)} className="!h-[28px] !px-1">
        <option value="">Auto (FEFO/FIFO) · {avail} avail</option>
        {layers.map((l) => <option key={l.id} value={l.id}>{l.lotNumber ?? `#${l.id}`}{l.expiryDate ? ` · exp ${fmtDate(l.expiryDate, tz)}` : ""} · {Number(l.qty)} left</option>)}
      </Select>
    </div>
  );
}
