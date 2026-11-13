"use client";
import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Attachments } from "@/components/shared/Attachments";
import type { AttachmentView } from "@/lib/services/attachments";

/**
 * Photos of one rented unit (its booking): "Before" at hand over, "After" when it comes back — so a dent is tied to the
 * unit that had it, not to the whole rental. The rental page loads `initial`; uploads refresh it.
 */
export function UnitPhotos({ bookingId, label, initial, canEdit }: { bookingId: number; label: string; initial: AttachmentView[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  if (!canEdit && !initial.length) return <span className="text-ink-soft">—</span>;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="text-[12px] text-brand hover:underline">
        {initial.length ? `${initial.length} photo${initial.length === 1 ? "" : "s"}` : "Add"}
      </button>
      {open && (
        <Modal title={`Photos — ${label}`} onClose={() => setOpen(false)} width="w-[620px]">
          <div className="p-3">
            <Attachments entity="rental_booking" entityId={bookingId} initial={initial} kinds={["before", "after", "photo"]} canEdit={canEdit} title="Unit photos" compact />
            <p className="mt-2 text-[12px] text-ink-soft">“Before” = condition at hand over, “After” = condition when it came back.</p>
          </div>
        </Modal>
      )}
    </>
  );
}
