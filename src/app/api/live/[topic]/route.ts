import { isDesktop } from "@/lib/runtime";

/**
 * Desktop app: Server-Sent Events for live order screens (lib/live.ts → lib/desktop/bus.ts). The topic carries an HMAC
 * (it can't be guessed from a location id) and the stream only says "changed" — screens refetch through their own
 * authorised actions, as with Supabase Realtime online. 404 on the hosted app.
 */
export const dynamic = "force-dynamic";
export async function GET(req: Request, { params }: { params: Promise<{ topic: string }> }) {
  if (!isDesktop()) return new Response("not found", { status: 404 });
  const { topic } = await params;
  if (!/^(orders|repairs|whatsapp)-\d+-[0-9a-f]{32}$/.test(topic)) return new Response("bad topic", { status: 400 });
  const shared = await import("@/lib/desktop/bus");
  if (process.env.DESKTOP_SETUP === "direct") shared.listenShared(); // setup D: other PCs' pings arrive through the database
  const bus = shared.liveBus();
  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const send = (s: string) => { try { ctrl.enqueue(enc.encode(s)); } catch { cleanup(); } };
      const onChange = () => send("event: changed\ndata: {}\n\n");
      const beat = setInterval(() => send(": keep-alive\n\n"), 25_000);
      bus.on(topic, onChange);
      send("retry: 3000\n\n");
      cleanup = () => { clearInterval(beat); bus.off(topic, onChange); };
      req.signal.addEventListener("abort", () => { cleanup(); try { ctrl.close(); } catch { /* closed */ } });
    },
    cancel() { cleanup(); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
