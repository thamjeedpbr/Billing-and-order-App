"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Thumb } from "@/components/store/StoreUI";
import { shrinkImage } from "@/components/used-devices/shrink";
import { setProductPictureAction } from "@/app/(app)/products/picture-actions";

/** A product's picture on the edit form. Saved at once; the rest of the form keeps what was typed. */
export function ProductPicture({ productId, url: initial }: { productId: number; url: string | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(initial);
  const [busy, setBusy] = useState(false);
  const save = async (file: File | null) => {
    setBusy(true);
    try {
      const r = await setProductPictureAction({ productId, file: file && (await shrinkImage(file)) });
      if (!r.ok) return toast(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message, "error");
      setUrl(r.data.url); toast(file ? "Picture saved" : "Picture removed");
    } catch { toast("The picture wasn't saved. Try again.", "error"); } finally { setBusy(false); }
  };
  return (
    <div className="flex items-center gap-3">
      <Thumb url={url} size={72} />
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" aria-label="Product picture" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void save(f); }} />
        <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Saving…" : url ? "Change picture" : "Add picture"}</Button>
        {url && <Button type="button" variant="ghost" disabled={busy} onClick={() => save(null)}>Remove</Button>}
      </div>
    </div>
  );
}
