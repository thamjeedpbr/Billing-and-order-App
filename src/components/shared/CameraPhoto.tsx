"use client";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";

/**
 * "Camera" for a photo on a computer. A phone or tablet opens its own camera app from `<input capture>`, but a computer
 * ignores `capture` and shows the file window, so there the webcam opens here instead. Call `intercept(e, onShot)` in the
 * camera input's onClick and render `camera`.
 */
export function useCameraPhoto() {
  const [take, setTake] = useState<((f: File) => void) | null>(null);
  const intercept = (e: MouseEvent, onShot: (f: File) => void) => {
    if (window.matchMedia("(pointer: coarse)").matches || !navigator.mediaDevices?.getUserMedia) return; // the device's own camera
    e.preventDefault();
    setTake(() => onShot);
  };
  const camera = take ? <CameraShot onClose={() => setTake(null)} onShot={(f) => { setTake(null); take(f); }} /> : null;
  return { intercept, camera };
}

function CameraShot({ onShot, onClose }: { onShot: (f: File) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");

  useEffect(() => {
    let stream: MediaStream | null = null, stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: "environment" } }), width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.current!.srcObject = stream;
        await video.current!.play();
        setCameras((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput"));
      } catch (e) {
        if (stop) return;
        const name = (e as { name?: string })?.name;
        setError(name === "NotAllowedError" ? "The camera is blocked. Allow it for this site in the browser's address bar, then try again."
          : name === "NotFoundError" ? "No camera found on this computer." : "The camera could not be started. Another program may be using it.");
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [deviceId]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const snap = () => {
    const v = video.current!;
    const c = document.createElement("canvas");
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((blob) => {
      if (blob) setShot({ file: new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }), url: URL.createObjectURL(blob) });
    }, "image/jpeg", 0.9);
  };

  return (
    <Modal title="Take a photo" onClose={onClose} width="w-[720px]" top>
      <div className="flex flex-col gap-3">
        {error ? <p className="rounded-lg bg-zebra px-3 py-2.5 text-[13.5px]">{error} You can also close this and upload a picture.</p> : (
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video ref={video} playsInline muted onLoadedData={() => setReady(true)} className={`max-h-[60vh] w-full object-contain ${shot ? "invisible" : ""}`} />
            {shot && /* eslint-disable-next-line @next/next/no-img-element -- a local preview (blob URL) */
              <img src={shot.url} alt="The photo just taken" className="absolute inset-0 h-full w-full object-contain" />}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {cameras.length > 1 && !shot && (
            <select value={deviceId} onChange={(e) => { setReady(false); setError(null); setDeviceId(e.target.value); }} className="h-[38px] max-w-[260px] rounded-md border border-line bg-white px-2 text-[13px]" aria-label="Camera">
              <option value="">Default camera</option>
              {cameras.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
            </select>
          )}
          <span className="ml-auto flex gap-2">
            {shot ? <>
              <Button type="button" variant="secondary" onClick={() => setShot(null)}>Retake</Button>
              <Button type="button" onClick={() => onShot(shot.file)}>Use photo</Button>
            </> : <>
              <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
              {!error && <Button type="button" disabled={!ready} onClick={snap}>Take photo</Button>}
            </>}
          </span>
        </div>
      </div>
    </Modal>
  );
}
