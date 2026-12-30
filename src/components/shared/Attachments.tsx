"use client";
import { useCameraPhoto } from "@/components/shared/CameraPhoto";
import { useRef, useState, useTransition } from "react";
import { Icon } from "@/components/shell/icons";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { uploadAttachmentAction, deleteAttachmentAction } from "@/lib/attachment-actions";
import type { AttachmentEntity, AttachmentKind } from "@/lib/db/schema";
import type { AttachmentView } from "@/lib/services/attachments";

const KIND_LABEL: Record<AttachmentKind, string> = { photo: "Photo", before: "Before", after: "After", id_proof: "ID proof", document: "Document", signature: "Signature", return_photo: "Buyer return", bill: "Bill" };

/** Phone photos are 3–12 MB: shrink to 1600 px JPEG in the browser before upload (keeps storage and the 5 MB cap happy). */
async function shrink(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 400_000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.82));
    return blob ? new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}

/**
 * Photos / ID proof on a record (repair job, used phone, rental, contact). The server page loads `initial` with
 * `listAttachments`; uploads and deletes refresh the page through revalidatePath.
 */
export function Attachments({ entity, entityId, initial, kinds = ["photo"], canEdit = true, title = "Photos", compact }: {
  entity: AttachmentEntity; entityId: number; initial: AttachmentView[]; kinds?: AttachmentKind[]; canEdit?: boolean; title?: string; compact?: boolean;
}) {
  const [kind, setKind] = useState<AttachmentKind>(kinds[0]!);
  const [busy, start] = useTransition();
  const [open, setOpen] = useState<AttachmentView | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const { ask, confirmDialog } = useConfirm();
  const { intercept, camera } = useCameraPhoto();

  const onFiles = (list: FileList | File[] | null) => {
    if (!list?.length) return;
    const files = Array.from(list);
    start(async () => {
      for (const f of files) {
        const res = await uploadAttachmentAction({ entity, entityId, kind, file: await shrink(f) });
        if (!res.ok) { toast(res.error.message, "error"); return; }
      }
      toast(files.length > 1 ? `${files.length} files added` : "File added");
    });
    if (fileRef.current) fileRef.current.value = "";
    if (camRef.current) camRef.current.value = "";
  };
  const remove = async (a: AttachmentView) => {
    if (!(await ask({ title: "Remove this file?", message: a.fileName, confirmLabel: "Remove file", danger: true }))) return;
    start(async () => {
      const res = await deleteAttachmentAction({ entity, entityId, id: a.id });
      if (!res.ok) toast(res.error.message, "error"); else toast("File removed");
    });
  };

  return (
    <div className={compact ? "" : "gbox p-3"}>
      {confirmDialog}
      {camera}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
        <span className="text-[12px] text-ink-soft">{initial.length || "none yet"}</span>
        {canEdit && (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {kinds.length > 1 && (
              <select value={kind} onChange={(e) => setKind(e.target.value as AttachmentKind)} className="h-8 rounded-md border border-line bg-white px-2 text-[13px]" aria-label="Kind of file">
                {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            )}
            <Button type="button" variant="secondary" className="h-8 px-2" disabled={busy} onClick={() => camRef.current?.click()}><Icon name="eye" className="h-4 w-4" /> Camera</Button>
            <Button type="button" variant="secondary" className="h-8 px-2" disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="upload" className="h-4 w-4" /> {busy ? "Uploading…" : "Upload"}</Button>
            <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onClick={(e) => intercept(e, (f) => onFiles([f]))} onChange={(e) => onFiles(e.target.files)} />
            <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => onFiles(e.target.files)} />
          </div>
        )}
      </div>
      {initial.length > 0 && (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {initial.map((a) => (
            <li key={a.id} className="group relative overflow-hidden rounded-lg border border-line bg-zebra">
              <button type="button" className="block aspect-square w-full" onClick={() => (a.contentType.startsWith("image/") ? setOpen(a) : window.open(a.url, "_blank"))} title={a.fileName}>
                {a.contentType.startsWith("image/") && a.url
                  ? <img src={a.url} alt={a.fileName} className="h-full w-full object-cover" loading="lazy" />
                  : <span className="flex h-full flex-col items-center justify-center gap-1 text-ink-soft"><Icon name="doc" className="h-6 w-6" /><span className="px-1 text-[11px] break-all">{a.fileName}</span></span>}
              </button>
              <span className="absolute left-1 top-1 rounded bg-white/90 px-1 text-[10px] font-medium text-ink">{KIND_LABEL[a.kind as AttachmentKind] ?? a.kind}</span>
              {canEdit && (
                <button type="button" onClick={() => remove(a)} className="absolute right-1 top-1 rounded bg-white/90 p-0.5 text-red-600 opacity-80 hover:opacity-100" aria-label="Remove file"><Icon name="trash" className="h-3.5 w-3.5" /></button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setOpen(null)} role="dialog" aria-label={open.fileName}>
          <img src={open.url} alt={open.fileName} className="max-h-full max-w-full rounded" />
        </div>
      )}
    </div>
  );
}
