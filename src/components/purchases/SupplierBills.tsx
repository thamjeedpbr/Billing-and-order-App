"use client";
import { useCameraPhoto } from "@/components/shared/CameraPhoto";
import { useRef, useState, useTransition } from "react";
import { Icon } from "@/components/shell/icons";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { uploadAttachmentAction, deleteAttachmentAction } from "@/lib/attachment-actions";
import type { AttachmentView } from "@/lib/services/attachments";
import { BILL_ACCEPT, BILL_MAX_FILES, fmtBytes } from "@/lib/purchase-bills";
import { useT } from "@/lib/i18n";
import { shrinkBill, type ShrunkBill } from "./shrinkBill";

/**
 * The supplier's bill on a purchase (docs/modules/purchases.md § Supplier's bill): one PDF, several photos or several
 * PDFs. Files are shrunk in the browser as soon as they are picked (shrinkBill.ts), then uploaded to the business's store.
 * - `BillPicker`: on the Buy stock form and Simple POS › Buy stock, before the purchase exists — the files wait in the
 *   form and `uploadBills` sends them once the purchase is saved.
 * - `SupplierBills`: on the purchase page — view, download, add and remove.
 */

/** Shrinks picked files; returns those that may go up, toasts those that can't. */
async function prepare(list: FileList | File[]): Promise<ShrunkBill[]> {
  const out: ShrunkBill[] = [];
  for (const f of Array.from(list)) {
    const r = await shrinkBill(f);
    if (r.error) toast(r.error, "error"); else out.push(r);
  }
  return out;
}

/** Sends the waiting files to a saved purchase. Returns how many could not be saved (the purchase itself is kept). */
export async function uploadBills(purchaseId: number, files: ShrunkBill[]): Promise<{ failed: number; error?: string }> {
  let failed = 0, error: string | undefined;
  for (const b of files) {
    const res = await uploadAttachmentAction({ entity: "purchase", entityId: purchaseId, kind: "bill", file: b.file }).catch(() => null);
    if (!res?.ok) { failed++; error ??= res && !res.ok ? res.error.message : "Could not upload the bill"; }
  }
  return { failed, error };
}

function PickButtons({ busy, onFiles, label, large }: { busy: boolean; onFiles: (l: FileList | File[]) => void; label: string; large?: boolean }) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const { intercept, camera } = useCameraPhoto();
  const pick = (el: HTMLInputElement | null) => { if (el?.files?.length) onFiles(el.files); if (el) el.value = ""; };
  const big = "flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-white text-[16px] font-semibold text-ink ring-1 ring-line active:scale-[.98] disabled:opacity-60";
  return (
    <div className={large ? "flex w-full gap-2" : "flex flex-wrap items-center gap-1.5"}>
      {large ? <>
        <button type="button" className={big} disabled={busy} onClick={() => camRef.current?.click()}><Icon name="eye" className="h-5 w-5 text-brand" /> {t("Bill photo")}</button>
        <button type="button" className={big} disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="upload" className="h-5 w-5 text-brand" /> {busy ? t("Working…") : t(label)}</button>
      </> : <>
        <Button type="button" variant="secondary" className="h-8 px-2" disabled={busy} onClick={() => camRef.current?.click()} title="Take a photo of the bill"><Icon name="eye" className="h-4 w-4" /> Photo</Button>
        <Button type="button" variant="secondary" className="h-8 px-2" disabled={busy} onClick={() => fileRef.current?.click()} title="Photos or PDF files"><Icon name="upload" className="h-4 w-4" /> {busy ? "Working…" : label}</Button>
      </>}
      <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onClick={(e) => intercept(e, (f) => onFiles([f]))} onChange={(e) => pick(e.currentTarget)} />
      {camera}
      <input ref={fileRef} type="file" accept={BILL_ACCEPT} multiple hidden onChange={(e) => pick(e.currentTarget)} />
    </div>
  );
}

const saved = (b: ShrunkBill) => (b.after < b.before ? `${fmtBytes(b.before)} → ${fmtBytes(b.after)}` : fmtBytes(b.after));

/** Files picked before the purchase is saved. `large`: the tablet's Simple POS sizes. */
export function BillPicker({ value, onChange, large }: { value: ShrunkBill[]; onChange: (v: ShrunkBill[]) => void; large?: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const onFiles = async (l: FileList | File[]) => {
    if (value.length + l.length > BILL_MAX_FILES) { toast(t("{n} files at most on one purchase", { n: BILL_MAX_FILES }), "error"); return; }
    setBusy(true);
    try { const got = await prepare(l); if (got.length) onChange([...value, ...got]); } finally { setBusy(false); }
  };
  const list = value.length > 0 && (
    <ul className="flex flex-col gap-1">
      {value.map((b, i) => (
        <li key={i} className={`flex items-center gap-2 border border-line bg-white px-2 ${large ? "rounded-2xl py-2 text-[15px]" : "rounded-md py-1 text-[12.5px]"}`}>
          <Icon name={b.file.type === "application/pdf" ? "doc" : "receipt"} className="h-4 w-4 shrink-0 text-brand" />
          <span className="min-w-0 flex-1 truncate" title={b.file.name}>{b.file.name}</span>
          <span className="shrink-0 tabular-nums text-ink-soft">{saved(b)}</span>
          <button type="button" className={`shrink-0 rounded text-ink-soft hover:text-stop ${large ? "h-9 w-9" : "p-0.5"}`} aria-label={t("Remove {name}", { name: b.file.name })} onClick={() => onChange(value.filter((_, j) => j !== i))}><Icon name="x" className="mx-auto h-3.5 w-3.5" /></button>
        </li>
      ))}
    </ul>
  );
  if (large) return <div className="mb-3 flex flex-col gap-2"><PickButtons busy={busy} onFiles={onFiles} label="Attach bill" large />{list}</div>;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-ink">Supplier&apos;s bill</span>
        <span className="text-[12px] text-ink-soft">{value.length ? `${value.length} file${value.length > 1 ? "s" : ""}` : "photo or PDF, if you have it"}</span>
        <div className="ml-auto"><PickButtons busy={busy} onFiles={onFiles} label="Attach" /></div>
      </div>
      {list}
    </div>
  );
}

/** The bill files on a saved purchase. The page loads `initial` (listPurchaseBills); changes refresh it (revalidatePath). */
export function SupplierBills({ purchaseId, initial, canEdit }: { purchaseId: number; initial: AttachmentView[]; canEdit: boolean }) {
  const [busy, start] = useTransition();
  const [open, setOpen] = useState<AttachmentView | null>(null);
  const { ask, confirmDialog } = useConfirm();
  const onFiles = (l: FileList | File[]) => {
    if (initial.length + l.length > BILL_MAX_FILES) { toast(`${BILL_MAX_FILES} files at most on one purchase`, "error"); return; }
    start(async () => {
      const got = await prepare(l);
      if (!got.length) return;
      const r = await uploadBills(purchaseId, got);
      if (r.failed) toast(r.error ?? "Could not upload the bill", "error");
      else toast(got.length > 1 ? `${got.length} files attached` : "Bill attached");
    });
  };
  const remove = async (a: AttachmentView) => {
    if (!(await ask({ title: "Remove this file?", message: a.fileName, confirmLabel: "Remove file", danger: true }))) return;
    start(async () => {
      const res = await deleteAttachmentAction({ entity: "purchase", entityId: purchaseId, id: a.id });
      if (!res.ok) toast(res.error.message, "error"); else toast("File removed");
    });
  };
  const isImg = (a: AttachmentView) => a.contentType.startsWith("image/") && !/heic|heif/.test(a.contentType);
  return (
    <div className="gbox p-3">
      {confirmDialog}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-[13.5px] font-semibold text-ink">Supplier&apos;s bill</h2>
        <span className="text-[12px] text-ink-soft">{initial.length || "none yet"}</span>
        {canEdit && <div className="ml-auto"><PickButtons busy={busy} onFiles={onFiles} label="Upload" /></div>}
      </div>
      {initial.length > 0 && (
        <ul className="grid grid-cols-3 gap-2">
          {initial.map((a) => (
            <li key={a.id} className="relative overflow-hidden rounded-lg border border-line bg-zebra">
              <button type="button" className="block aspect-[3/4] w-full" title={a.fileName}
                onClick={() => (isImg(a) && a.url ? setOpen(a) : a.url && window.open(a.url, "_blank", "noopener"))}>
                {isImg(a) && a.url
                  ? <img src={a.url} alt={a.fileName} className="h-full w-full object-cover" loading="lazy" />
                  : <span className="flex h-full flex-col items-center justify-center gap-1 text-ink-soft"><Icon name="doc" className="h-6 w-6 text-brand" /><span className="px-1 text-center text-[11px] break-all">{a.fileName}</span></span>}
              </button>
              <div className="flex items-center gap-1 border-t border-line bg-white px-1.5 py-0.5 text-[11px]">
                <span className="flex-1 truncate tabular-nums text-ink-soft">{fmtBytes(a.size)}</span>
                {(a.downloadUrl || a.url) && <a href={a.downloadUrl || a.url} download={a.fileName} className="rounded p-0.5 text-brand hover:bg-sel" aria-label={`Download ${a.fileName}`} title="Download"><Icon name="download" className="h-3.5 w-3.5" /></a>}
                {canEdit && <button type="button" onClick={() => remove(a)} disabled={busy} className="rounded p-0.5 text-stop hover:bg-sel" aria-label={`Remove ${a.fileName}`} title="Remove"><Icon name="trash" className="h-3.5 w-3.5" /></button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setOpen(null)} role="dialog" aria-label={open.fileName}>
          <img src={open.url} alt={open.fileName} className="max-h-full max-w-full rounded bg-white" />
        </div>
      )}
    </div>
  );
}
