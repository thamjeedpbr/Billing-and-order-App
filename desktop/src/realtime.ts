/**
 * Listens for the website's "something changed" ping (near-instant sync, docs/18 §7c): a Supabase Realtime broadcast
 * channel, spoken directly over a WebSocket (Phoenix protocol, JSON v1) so the shell needs no extra package. The ping
 * carries no data; the shell then runs a sync, which pulls through the PC's device token. Reconnects by itself.
 */
export type Live = { url: string; key: string; topic: string };

export function listen(live: Live, onChanged: () => void, onState: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false, ref = 0, wait = 2_000;
  let beat: NodeJS.Timeout | undefined, retry: NodeJS.Timeout | undefined;
  const topic = `realtime:${live.topic}`;
  const send = (m: { topic: string; event: string; payload: unknown }) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ ...m, ref: String(++ref) }));

  const connect = () => {
    if (stopped) return;
    ws = new WebSocket(`${live.url.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${encodeURIComponent(live.key)}&vsn=1.0.0`);
    ws.onopen = () => {
      send({ topic, event: "phx_join", payload: { config: { broadcast: { ack: false, self: false }, presence: { key: "" }, postgres_changes: [], private: false }, access_token: live.key } });
      beat = setInterval(() => send({ topic: "phoenix", event: "heartbeat", payload: {} }), 25_000);
    };
    ws.onmessage = (e) => {
      let m: { topic?: string; event?: string; payload?: { status?: string; event?: string } };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.topic !== topic) return;
      if (m.event === "phx_reply" && m.payload?.status === "ok") { wait = 2_000; onState(true); }
      else if (m.event === "broadcast" && m.payload?.event === "changed") onChanged();
      else if (m.event === "phx_error" || m.event === "phx_close") ws?.close();
    };
    ws.onclose = () => {
      clearInterval(beat);
      onState(false);
      if (stopped) return;
      retry = setTimeout(connect, wait);
      wait = Math.min(wait * 2, 60_000);
    };
    ws.onerror = () => ws?.close();
  };
  connect();
  return () => { stopped = true; clearInterval(beat); clearTimeout(retry); ws?.close(); };
}
