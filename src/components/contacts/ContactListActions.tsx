"use client";
import { useTransition } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { exportContactsCsv, type ContactListQuery } from "@/lib/services/contacts";
import { saveBlob } from "@/lib/download";

/** Download the current list (every page, current filters) as CSV — opens in Excel / Sheets. */
export function ExportContactsButton({ query, filename }: { query: ContactListQuery; filename: string }) {
  const [pending, start] = useTransition();
  return (
    <Button variant="secondary" disabled={pending} onClick={() => start(async () => {
      try {
        const csv = await exportContactsCsv(query);
        saveBlob(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }), `${filename}-${new Date().toISOString().slice(0, 10)}.csv`);
        toast("Export downloaded");
      } catch { toast("Could not export — check your permission (contact.export)", "error"); }
    })}>{pending ? "Exporting…" : "Export CSV"}</Button>
  );
}

/** Same for one contact's statement rows. */
export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: unknown) => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = [header, ...rows].map((r) => r.map(esc).join(",")).join("\n");
  saveBlob(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }), filename);
}
