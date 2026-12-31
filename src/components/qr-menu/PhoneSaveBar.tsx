import { Button } from "@/components/ui";

/** Phones: the preview takes the place of the form, and Save stays in reach (the page header's buttons fold under ⋮ there). */
export function PhoneSaveBar({ preview, onPreview, dirty, busy, canEdit, onSave }: { preview: boolean; onPreview: (on: boolean) => void; dirty: boolean; busy: boolean; canEdit: boolean; onSave: () => void }) {
  return (
    <div className="sticky bottom-2 z-30 -mx-1 flex gap-2 rounded-xl border border-line bg-white p-2 shadow-[0_4px_18px_rgba(16,24,40,.16)] sm:bottom-3 lg:hidden">
      <Button type="button" variant="secondary" className="flex-1" onClick={() => onPreview(!preview)}>{preview ? "Back to editing" : "Preview"}</Button>
      {canEdit && <Button type="button" className="flex-1 sm:hidden" disabled={busy || !dirty} onClick={onSave}>{busy ? "Saving…" : "Save"}</Button>}
    </div>
  );
}
