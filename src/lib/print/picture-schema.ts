import { z } from "zod";
import { fromBase64, widthBytes } from "./bitmap";
import { BAND_ROWS, MAX_ROWS, type Band } from "./picture";

/** The server's check of a receipt picture sent by the counter (picture.ts). */
export const bandSchema = z.object({
  w: z.number().int().min(8).max(832),
  h: z.number().int().min(1).max(BAND_ROWS),
  /** base64 of the packed rows (bitmap.ts), 1 = black */
  data: z.string().min(4).max(80_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).refine((b) => { try { return fromBase64(b.data).length === widthBytes(b.w) * b.h; } catch { return false; } }, { message: "Bad picture size", path: ["data"] });
export const pictureSchema = z.array(bandSchema).min(1).max(Math.ceil(MAX_ROWS / BAND_ROWS));
// the plain type in picture.ts must stay the same shape
const _sameShape: Band = {} as z.infer<typeof bandSchema>; void _sameShape;

