"use client";
import { useTransition } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { exportContactsCsv, type ContactListQuery } from "@/lib/services/contacts";

/** Download the current list (every page, current filters) as CSV — opens in Excel / Sheets. */
export function ExportContactsButton({ query, filename }: { query: ContactListQuery; filename: string }) {
  const [pending, start] = useTransition();
  return (
    <Button variant="secondary" disabled={pending} onClick={() => start(async () => {
      try {
        const csv = await exportContactsCsv(query);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
        a.download = `${filename}-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click(); URL.revokeObjectURL(a.href);
        toast("Export downloaded");
      } catch { toast("Could not export — check your permission (contact.export)", "error"); }
    })}>{pending ? "Exporting…" : "Export CSV"}</Button>
  );
}

/** Same for one contact's statement rows. */
export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: unknown) => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = [header, ...rows].map((r) => r.map(esc).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = filename; a.click(); URL.revokeObjectURL(a.href);
}
