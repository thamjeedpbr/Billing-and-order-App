"use client";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { uploadAttachmentAction } from "@/lib/attachment-actions";
import type { AttachmentEntity } from "@/lib/db/schema";
import type { AttachmentView } from "@/lib/services/attachments";
import { latestSignatures, SIGNATURE_LABEL as MOMENT_LABEL, type SignatureMoment } from "@/lib/signatures";

/**
 * On-screen signature (docs/25): the customer signs with a finger or the mouse; the drawing is saved as a PNG
 * attachment (kind `signature`, file name `signature-<moment>.png`, see services/attachments.ts).
 */

export type PadHandle = { isEmpty: () => boolean; clear: () => void; toFile: (moment: SignatureMoment) => Promise<File | null> };

/** The drawing area. Pointer events cover mouse, pen and touch; `touch-action: none` stops the page scrolling while signing. */
export const SignaturePad = forwardRef<PadHandle, { height?: number; onChange?: (empty: boolean) => void }>(function SignaturePad({ height = 180, onChange }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  const mark = (v: boolean) => { setEmpty(v); onChange?.(v); };

  useEffect(() => {
    const c = canvas.current!;
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    c.width = c.offsetWidth * ratio; c.height = c.offsetHeight * ratio;
    const g = c.getContext("2d")!;
    g.scale(ratio, ratio); g.lineWidth = 2.2; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#0b1f44";
  }, []);
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true;
    const g = e.currentTarget.getContext("2d")!; const [x, y] = at(e);
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + 0.1, y + 0.1); g.stroke();
    if (empty) mark(false);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const g = e.currentTarget.getContext("2d")!; const [x, y] = at(e);
    g.lineTo(x, y); g.stroke();
  };
  const up = () => { drawing.current = false; };

  useImperativeHandle(ref, () => ({
    isEmpty: () => empty,
    clear: () => { const c = canvas.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); mark(true); },
    toFile: async (moment) => {
      if (empty) return null;
      const c = canvas.current!;
      // white background so the PNG prints the same on paper and on screen
      const out = document.createElement("canvas"); out.width = c.width; out.height = c.height;
      const g = out.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, out.width, out.height); g.drawImage(c, 0, 0);
      const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/png"));
      return blob ? new File([blob], `signature-${moment}.png`, { type: "image/png" }) : null;
    },
  }));

  return (
    <div className="flex flex-col gap-1">
      <canvas ref={canvas} style={{ height, touchAction: "none" }} className="w-full cursor-crosshair rounded-md border border-dashed border-line bg-white"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up} aria-label="Sign here" />
      <div className="flex items-center justify-between text-[12px] text-ink-soft">
        <span>Sign above with a finger or the mouse</span>
        <button type="button" className="font-medium text-accent hover:underline" onClick={() => { const c = canvas.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); mark(true); }}>Clear</button>
      </div>
    </div>
  );
});

/** Save a drawn signature on a record. */
export async function saveSignature(entity: AttachmentEntity, entityId: number, file: File) {
  return uploadAttachmentAction({ entity, entityId, kind: "signature", file });
}

/** A modal with the pad. Once stored it closes, or — when `onSaved` is given — hands over to it (e.g. to go on to Deliver). */
export function SignatureModal({ entity, entityId, moment, title, note, onClose, onSaved }: {
  entity: AttachmentEntity; entityId: number; moment: SignatureMoment; title?: string; note?: string; onClose: () => void; onSaved?: () => void;
}) {
  const pad = useRef<PadHandle>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [empty, setEmpty] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const f = await pad.current?.toFile(moment);
    if (!f) { setErr("Ask the customer to sign first"); return; }
    const r = await saveSignature(entity, entityId, f);
    if (!r.ok) { setErr(r.error.message); return; }
    toast("Signature saved"); router.refresh();
    if (onSaved) onSaved(); else onClose();
  });
  return (
    <Modal title={title ?? "Customer signature"} onClose={onClose} width="w-[620px]">
      <div className="flex flex-col gap-3">
        {note && <p className="text-[13.5px] text-ink-soft">{note}</p>}
        <SignaturePad ref={pad} onChange={setEmpty} height={200} />
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || empty} onClick={save}>{pending ? "Saving…" : "Save signature"}</Button></div>
      </div>
    </Modal>
  );
}

/** The "Signatures" card on a record page: each moment's signature, and a Sign button where allowed. */
export function SignaturesCard({ entity, entityId, items, moments, canSign }: {
  entity: AttachmentEntity; entityId: number; items: AttachmentView[]; moments: SignatureMoment[]; canSign: boolean;
}) {
  const [open, setOpen] = useState<SignatureMoment | null>(null);
  const got = latestSignatures(items);
  return (
    <div className="gbox p-3">
      <h3 className="mb-2 text-[13px] font-semibold text-ink">Customer signature</h3>
      <ul className="flex flex-col gap-2">
        {moments.map((m) => (
          <li key={m} className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="text-ink-soft">{MOMENT_LABEL[m]}</span>
              {canSign && <button type="button" className="font-medium text-accent hover:underline" onClick={() => setOpen(m)}>{got[m] ? "Sign again" : "Sign"}</button>}
            </div>
            {got[m]?.url ? <img src={got[m]!.url} alt={`Signature ${MOMENT_LABEL[m].toLowerCase()}`} className="h-20 w-full rounded border border-line bg-white object-contain" />
              : <span className="text-[12.5px] text-ink-soft">Not signed</span>}
          </li>
        ))}
      </ul>
      {open && <SignatureModal entity={entity} entityId={entityId} moment={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
