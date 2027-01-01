"use client";
import { useCameraPhoto } from "@/components/shared/CameraPhoto";
import { useEffect, useMemo, useRef } from "react";
import { Button } from "@/components/ui";

/**
 * Photos picked before the record exists (the buy screen): kept in the browser and uploaded as attachments once the
 * phone is saved. Camera opens the back camera on phones; Upload takes images from the gallery / disk.
 */
export function PhotoPicker({ label, files, onChange, multiple, required, error }: { label: string; files: File[]; onChange: (f: File[]) => void; multiple?: boolean; required?: boolean; error?: string[] }) {
  const cam = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const urls = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  const { intercept, camera } = useCameraPhoto();
  const add = (list: FileList | File[] | null) => {
    const picked = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
    if (picked.length) onChange(multiple ? [...files, ...picked].slice(0, 12) : [...files, ...picked].slice(0, 2));
    if (cam.current) cam.current.value = "";
    if (pick.current) pick.current.value = "";
  };
  return (
    <div className="flex flex-col gap-1.5">
      {camera}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[13.5px] font-medium text-ink-soft">{label}{required && <span className="text-stop"> *</span>}</span>
        <span className="ml-auto flex gap-1.5">
          <Button type="button" variant="secondary" className="h-8 px-2" onClick={() => cam.current?.click()}>Camera</Button>
          <Button type="button" variant="secondary" className="h-8 px-2" onClick={() => pick.current?.click()}>Upload</Button>
        </span>
        <input ref={cam} type="file" accept="image/*" capture="environment" hidden onClick={(e) => intercept(e, (f) => add([f]))} onChange={(e) => add(e.target.files)} />
        <input ref={pick} type="file" accept="image/*" multiple={multiple} hidden onChange={(e) => add(e.target.files)} />
      </div>
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="relative h-16 w-16 overflow-hidden rounded-md border border-line bg-zebra">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (blob URL) */}
              <img src={urls[i]} alt={f.name} className="h-full w-full object-cover" />
              <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))} className="absolute right-0.5 top-0.5 rounded bg-white/90 p-0.5 text-stop" aria-label="Remove photo">×</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-[12.5px] text-stop">{error.join(", ")}</p>}
    </div>
  );
}
