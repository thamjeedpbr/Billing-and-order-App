"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Weighing-scale reader over the browser's Web Serial API (Chrome / Edge, USB or Bluetooth-serial scales).
 * Most retail scales stream "ST,GS,  1.620kg" style lines; we take the last number seen as the live weight.
 * kitchen-orders.md §4c — manual entry stays the fallback when no scale is connected.
 */
type SerialPortLike = { open: (o: { baudRate: number }) => Promise<void>; close: () => Promise<void>; readable: ReadableStream<Uint8Array> | null };
type SerialLike = { requestPort: () => Promise<SerialPortLike> };

export function useScale() {
  const supported = typeof navigator !== "undefined" && "serial" in navigator;
  const [connected, setConnected] = useState(false);
  const [weight, setWeight] = useState<number | null>(null);
  const [stable, setStable] = useState(false);
  const port = useRef<SerialPortLike | null>(null);
  const reader = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const last = useRef<{ w: number; n: number }>({ w: -1, n: 0 });

  const disconnect = useCallback(async () => {
    try { await reader.current?.cancel(); } catch { /* ignore */ }
    try { await port.current?.close(); } catch { /* ignore */ }
    reader.current = null; port.current = null; setConnected(false);
  }, []);

  const connect = useCallback(async (baudRate = 9600) => {
    if (!supported) return false;
    try {
      const p = await (navigator as unknown as { serial: SerialLike }).serial.requestPort();
      await p.open({ baudRate });
      port.current = p; setConnected(true);
      const r = p.readable!.getReader(); reader.current = r;
      const dec = new TextDecoder(); let buf = "";
      (async () => {
        try {
          for (;;) {
            const { value, done } = await r.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const parts = buf.split(/[\r\n]+/); buf = parts.pop() ?? "";
            for (const line of parts) {
              const m = line.match(/-?\d+(?:\.\d+)?/g);
              if (!m) continue;
              const w = Number(m[m.length - 1]);
              if (!Number.isFinite(w)) continue;
              // "stable" = same reading 3 times in a row (scales without an ST flag)
              last.current = last.current.w === w ? { w, n: last.current.n + 1 } : { w, n: 1 };
              setWeight(w); setStable(/\bST\b/.test(line) || last.current.n >= 3);
            }
          }
        } catch { /* port closed */ } finally { setConnected(false); }
      })();
      return true;
    } catch { return false; }
  }, [supported]);

  useEffect(() => () => { void disconnect(); }, [disconnect]);
  return { supported, connected, weight, stable, connect, disconnect };
}
