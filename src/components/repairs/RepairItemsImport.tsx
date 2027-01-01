"use client";
import { Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import type { ImportItem } from "@/lib/repair-import-shape";
import type { RepairSettings } from "@/lib/services/repair-settings";
import { RepairFileRows, RepairFileStep, useRepairFile } from "./RepairImportFile";

/** "Import from Excel" on New job: the items of the picked customer. They land on the form, nothing is saved here. */
export function RepairItemsImport({ settings, sym, room, onAdd, onClose }: { settings: RepairSettings; sym: string; /** how many more items the job can take */ room: number; onAdd: (items: ImportItem[]) => void; onClose: () => void }) {
  const api = useRepairFile({ settings, customers: false });
  const picked = api.lines.filter((l) => l.on), over = picked.length - room;
  return (
    <Modal title="Import items from Excel" onClose={onClose} width="w-[760px]">
      <div className="flex flex-col gap-3">
        <RepairFileStep api={api} customers={false} />
        {api.lines.length > 0 && api.ready && <div className="max-h-[46vh] overflow-auto rounded-[10px] border border-line"><RepairFileRows api={api} lines={api.lines} sym={sym} /></div>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-3">
          {over > 0 && <span className="min-w-0 flex-1 text-[13px] text-stop">This job has room for {room} more item{room === 1 ? "" : "s"}. Untick {over}, or make a second job.</span>}
          <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
          <Button type="button" disabled={!api.ready || !picked.length || over > 0} onClick={() => onAdd(picked.map((l) => l.item))}>{picked.length ? `Add ${picked.length} item${picked.length === 1 ? "" : "s"}` : "Add items"}</Button>
        </div>
      </div>
    </Modal>
  );
}
