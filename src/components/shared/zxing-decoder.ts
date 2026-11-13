import { BarcodeFormat, BinaryBitmap, DecodeHintType, HTMLCanvasElementLuminanceSource, HybridBinarizer, MultiFormatReader } from "@zxing/library";

/**
 * The camera-scan fallback for browsers without BarcodeDetector (iPhone / iPad Safari, Firefox). CameraScan loads this
 * file with a dynamic import only when it is needed, so ZXing never ships in the page bundles.
 * Each call to `read(video)` grabs one frame and returns the text of the barcode in it, or null.
 */
export function createZxingDecoder() {
  const reader = new MultiFormatReader();
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF, BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX,
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  reader.setHints(hints);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  return {
    read(video: HTMLVideoElement): string | null {
      const w = video.videoWidth, h = video.videoHeight;
      if (!ctx || !w || !h) return null;
      // a phone camera gives 1920×1080 or more; ~1000px wide is plenty for a barcode and keeps each try fast
      const k = Math.min(1, 1024 / w);
      canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        return reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(new HTMLCanvasElementLuminanceSource(canvas)))).getText();
      } catch {
        return null; // NotFoundException: no barcode in this frame
      } finally {
        reader.reset();
      }
    },
  };
}
