import "@/lib/desktop"; // window.BillingAndroid's type

/**
 * Save a file the page made itself (a CSV export, a PDF, a JSON file, printer commands). Client-side only.
 * A browser and the Windows / Mac app download it as usual. The Android tablet app's WebView can't download a `blob:`
 * link (the tap did nothing), so the app writes the file to the tablet's Downloads folder itself
 * (MainActivity.Bridge.saveFile) and says so; an older tablet app without that falls back to the link.
 */
export function saveBlob(blob: Blob, name: string): void {
  const android = typeof window !== "undefined" ? window.BillingAndroid : undefined;
  if (android?.saveFile) {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      android.saveFile!(name, blob.type || "application/octet-stream", dataUrl.slice(dataUrl.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
