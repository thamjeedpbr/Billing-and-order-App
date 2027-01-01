"use client";
const MAX_SIDE = 1600, MAX_CHARS = 900_000;

/** The picture of a printed form as a small JPEG data URL (long side 1600 px): only a guide behind the fields. Throws when the browser can't open it. */
export async function scanToDataUrl(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  try {
    for (let side = MAX_SIDE; side >= 600; side = Math.round(side * 0.8)) {
      const z = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bmp.width * z)); c.height = Math.max(1, Math.round(bmp.height * z));
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = "high"; g.drawImage(bmp, 0, 0, c.width, c.height);
      const url = c.toDataURL("image/jpeg", 0.75);
      if (url.length <= MAX_CHARS) return url;
    }
    throw new Error("too big");
  } finally { bmp.close(); }
}
