"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";

/**
 * Scan a barcode / QR code with the device camera (an IMEI on the box, a price tag) and hand the text back.
 * Uses the browser's own BarcodeDetector (Chrome / Edge on Android, Windows, macOS; Samsung Internet). Where it is
 * missing (iPhone Safari, Firefox) the dialog says so and the field can still be typed or filled by a USB / Bluetooth
 * scanner. No library is bundled, so nothing loads until the dialog opens.
 *
 * Shared: used phones (list search, buy screen IMEI), repair New job IMEI; meant for the POS search later.
 */
type Detected = { rawValue: string };
type Detector = { detect: (src: CanvasImageSource) => Promise<Detected[]> };
type DetectorCtor = { new (o?: { formats?: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };
const WANT = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "upc_e", "qr_code", "data_matrix", "itf"];

/** Whether this browser can scan with the camera at all (BarcodeDetector + a camera API). */
export function cameraScanSupported(): boolean {
  return typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia;
}

/**
 * A small "Scan" button that opens the camera dialog. `onScan` gets the text read (trimmed). `digits` keeps only
 * digits (IMEI). `label` / `className` style the button.
 */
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
  const [error, setError] = useState<string | null>(() => cameraScanSupported() ? null : "This browser can't read barcodes with the camera. Use Chrome on Android or a computer, type the number, or use a barcode scanner.");
  useEffect(() => {
    if (error) return;
    let stream: MediaStream | null = null; let stop = false; let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const Ctor = (window as unknown as { BarcodeDetector: DetectorCtor }).BarcodeDetector;
        const have = (await Ctor.getSupportedFormats?.()) ?? WANT;
        const detector = new Ctor({ formats: WANT.filter((f) => have.includes(f)) });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stop) return;
        const v = video.current!;
        v.srcObject = stream; await v.play();
        const tick = async () => {
          if (stop) return;
          try {
            const hits = v.readyState >= 2 ? await detector.detect(v) : [];
            const raw = hits.map((h) => h.rawValue.trim()).find(Boolean);
            const value = raw && digits ? raw.replace(/\D/g, "") : raw;
            if (value) { stop = true; navigator.vibrate?.(60); done.current(value); return; }
          } catch { /* a frame that could not be read */ }
          timer = setTimeout(tick, 180);
        };
        void tick();
      } catch (e) {
        const name = (e as { name?: string })?.name;
        setError(name === "NotAllowedError" ? "Camera permission was refused — allow the camera for this site and try again." : name === "NotFoundError" ? "No camera found on this device." : "The camera could not be started.");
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
