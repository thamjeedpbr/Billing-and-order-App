"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { desktop, isDesktopApp } from "@/lib/desktop";

/**
 * Scan a barcode / QR code with the device camera (an IMEI on the box, a price tag) and hand the text back.
 * Uses the browser's own BarcodeDetector where it exists (Chrome / Edge on Android, Windows, macOS; Samsung Internet).
 * Elsewhere (iPhone / iPad Safari, Firefox) it falls back to ZXing (`./zxing-decoder`, @zxing/library), loaded with a
 * dynamic import only then, so nothing extra ships in the page bundles. Both read EAN-13/8, UPC-A/E, Code 128/39,
 * ITF, QR and Data Matrix. The field can always be typed or filled by a USB / Bluetooth scanner instead.
 *
 * Shared: POS and Simple POS search, sale / purchase line entry, used phones (list search, buy screen IMEI), repair New job IMEI.
 */
type Detected = { rawValue: string };
type Detector = { detect: (src: CanvasImageSource) => Promise<Detected[]> };
type DetectorCtor = { new (o?: { formats?: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };
const WANT = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "upc_e", "qr_code", "data_matrix", "itf"];

/** Whether this browser can scan with the camera at all — a camera API (https only); the decoder is BarcodeDetector or ZXing. */
export function cameraScanSupported(): boolean {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

/** One frame → the barcode text in it, or null. BarcodeDetector when the browser has it (with our formats), else ZXing. */
async function makeReader(): Promise<(v: HTMLVideoElement) => Promise<string | null>> {
  const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (Ctor) {
    const have = (await Ctor.getSupportedFormats?.().catch(() => [] as string[])) ?? WANT;
    const formats = WANT.filter((f) => have.includes(f));
    if (formats.length) {
      const detector = new Ctor({ formats });
      return async (v) => (await detector.detect(v)).map((h) => h.rawValue.trim()).find(Boolean) ?? null;
    }
  }
  const { createZxingDecoder } = await import("./zxing-decoder");
  const z = createZxingDecoder();
  return async (v) => z.read(v)?.trim() || null;
}

/**
 * A small "Scan" button that opens the camera dialog. `onScan` gets the text read (trimmed). `digits` keeps only
 * digits (IMEI). `label` / `className` style the button.
 */
/** In the Windows / Mac app the camera is the operating system's to allow, not a site's (desktop/src/main.ts permissions()). */
function refusedMessage(): string {
  if (!isDesktopApp()) return "Camera permission was refused — allow the camera for this site and try again.";
  if (desktop()?.platform === "darwin") return "The camera is turned off for Quikpair ERP — open System Settings › Privacy & Security › Camera, turn on Quikpair ERP, then try again.";
  return "The camera is turned off for desktop apps — open Settings › Privacy › Camera, turn on “Let desktop apps access your camera”, then try again.";
}

export function CameraScan({ onScan, digits = false, label = "Scan", title = "Scan with the camera", className = "" }: {
  onScan: (value: string) => void; digits?: boolean; label?: string; title?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" className={`!h-[30px] !px-2 ${className}`} title={title} aria-label={title} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10" /></svg>
        {label && <span>{label}</span>}
      </Button>
      {open && <ScanDialog digits={digits} onClose={() => setOpen(false)} onScan={(v) => { setOpen(false); onScan(v); }} />}
    </>
  );
}

function ScanDialog({ onScan, onClose, digits }: { onScan: (v: string) => void; onClose: () => void; digits: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const done = useRef(onScan);
  useEffect(() => { done.current = onScan; }, [onScan]);
  const [error, setError] = useState<string | null>(() => cameraScanSupported() ? null : "This browser can't open the camera here (it needs a secure https page). Type the number, or use a barcode scanner.");
  useEffect(() => {
    if (error) return;
    let stream: MediaStream | null = null; let stop = false; let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        // start the camera and load the decoder side by side (ZXing is a separate chunk, fetched on first use)
        const cam = navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        cam.then((s) => { stream = s; if (stop) s.getTracks().forEach((t) => t.stop()); }, () => {});
        const [read, s] = await Promise.all([makeReader(), cam]);
        if (stop) return;
        const v = video.current!;
        v.srcObject = s; await v.play();
        const tick = async () => {
          if (stop) return;
          try {
            const raw = v.readyState >= 2 ? await read(v) : null;
            const value = raw && digits ? raw.replace(/\D/g, "") : raw;
            if (value) { stop = true; navigator.vibrate?.(60); done.current(value); return; }
          } catch { /* a frame that could not be read */ }
          timer = setTimeout(tick, 200);
        };
        void tick();
      } catch (e) {
        (stream as MediaStream | null)?.getTracks().forEach((t) => t.stop()); // set by the camera promise, out of TS's sight
        const name = (e as { name?: string })?.name;
        setError(name === "NotAllowedError" ? refusedMessage() : name === "NotFoundError" ? "No camera found on this device."
          : name === "ChunkLoadError" ? "The scanner could not be loaded — check the connection and try again." : "The camera could not be started.");
      }
    })();
    return () => { stop = true; if (timer) clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [error, digits]);
  return (
    <Modal title="Scan" onClose={onClose} width="w-[420px]">
      <div className="flex flex-col gap-2">
        {error ? <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">{error}</p> : (
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video ref={video} playsInline muted className="aspect-[4/3] w-full object-cover" />
            <div className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2 bg-red-500/80" />
          </div>
        )}
        {!error && <p className="text-[12.5px] text-ink-soft">Hold the barcode inside the frame — it reads by itself.</p>}
        <div className="flex justify-end"><Button type="button" variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}
