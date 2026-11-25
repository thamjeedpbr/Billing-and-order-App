/**
 * The door between the app's database driver (postgres.js) and PGlite: a PostgreSQL wire-protocol listener, on a Unix
 * socket inside the app's private folder (or a TCP port in tests), that feeds each message to PGlite and writes the
 * answer back.
 *
 * PGlite is ONE session — one backend, one open transaction, one unnamed prepared statement. Real Postgres gives every
 * connection its own. So this bridge lets one connection at a time own the session, and keeps it for that connection
 * until the backend says it is idle again (ReadyForQuery, status 'I'): through a whole BEGIN … COMMIT, and through the
 * two round trips the driver uses for a query with parameters (Parse/Describe/Flush, then Bind/Execute/Sync). Other
 * connections wait their turn; none can land in the middle of someone else's transaction or statement.
 *
 * Why not @electric-sql/pglite-socket: it shares the session between connections outside a transaction (two queries
 * with parameters can cross), and after one internal error its queue never runs again (docs/24 §3.3c).
 *
 * Not carried: LISTEN / NOTIFY (nothing is ever sent unasked) and query cancel. The app uses neither on a tablet.
 */
import fs from "node:fs";
import net from "node:net";
import type { PGlite } from "@electric-sql/pglite";

const SSL_REQUEST = 80877103, GSS_REQUEST = 80877104, CANCEL_REQUEST = 80877102, PROTOCOL_3 = 196608;
const SYNC = new Uint8Array([0x53, 0, 0, 0, 4]);
const WAIT_WARNING_MS = 15_000;

type Conn = {
  id: number;
  socket: net.Socket;
  inbox: Buffer;           // bytes not yet a whole message
  started: boolean;        // the start-up message has been seen
  frames: Uint8Array[];    // whole messages waiting for the session
  running: boolean;        // a message of this connection is inside PGlite right now
  closed: boolean;
  waitingSince: number;    // 0 = not waiting
  // reading the backend's answer, to spot ReadyForQuery
  head: Buffer; headLen: number; skip: number; ready: number | null;
};

export type BridgeOptions = { path?: string; port?: number; host?: string; log?: (line: string) => void;
  /** The database engine itself has died (PGlite: "Program terminated"): nothing more can be served — restart the process. */
  onFatal?: (why: string) => void };

export class PgBridge {
  private server = net.createServer((s) => this.accept(s));
  private conns = new Set<Conn>();
  private holder: Conn | null = null; // the connection that owns PGlite's session
  private waiters: Conn[] = [];
  private nextId = 1;
  private log: (line: string) => void;
  private watchdog: NodeJS.Timeout | null = null;

  constructor(private db: PGlite, private opts: BridgeOptions) {
    this.log = opts.log ?? (() => {});
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      const up = () => {
        this.server.off("error", reject);
        this.watchdog = setInterval(() => this.warnWaiters(), 5000);
        this.watchdog.unref();
        resolve();
      };
      if (this.opts.path) {
        try { fs.unlinkSync(this.opts.path); } catch { /* no stale socket */ }
        this.server.listen(this.opts.path, () => { try { fs.chmodSync(this.opts.path!, 0o600); } catch { /* best effort */ } up(); });
      } else this.server.listen(this.opts.port ?? 0, this.opts.host ?? "127.0.0.1", up);
    });
  }
  get port(): number { const a = this.server.address(); return typeof a === "object" && a ? a.port : 0; }

  async close(): Promise<void> {
    if (this.watchdog) clearInterval(this.watchdog);
    for (const c of this.conns) { c.closed = true; c.frames = []; c.socket.destroy(); }
    await new Promise<void>((r) => this.server.close(() => r()));
    // let a message that is inside PGlite finish, then leave the session clean
    await this.db.runExclusive(async () => {});
    await this.resetSession();
    if (this.opts.path) { try { fs.unlinkSync(this.opts.path); } catch { /* already gone */ } }
  }

  private accept(socket: net.Socket) {
    const c: Conn = { id: this.nextId++, socket, inbox: Buffer.alloc(0), started: false, frames: [], running: false, closed: false, waitingSince: 0,
      head: Buffer.alloc(5), headLen: 0, skip: 0, ready: null };
    this.conns.add(c);
    socket.setNoDelay(true);
    socket.on("data", (d) => { if (c.closed) return; c.inbox = c.inbox.length ? Buffer.concat([c.inbox, d]) : d; this.split(c); this.pump(c); });
    socket.on("error", () => { /* "close" follows */ });
    socket.on("close", () => this.gone(c));
  }

  /** Cut the inbox into whole messages. The first message of a connection has no type byte. */
  private split(c: Conn) {
    for (;;) {
      if (!c.started) {
        if (c.inbox.length < 8) return;
        const len = c.inbox.readInt32BE(0), code = c.inbox.readInt32BE(4);
        if (len === 8 && (code === SSL_REQUEST || code === GSS_REQUEST)) { c.socket.write("N"); c.inbox = c.inbox.subarray(8); continue; } // no TLS on a local socket
        if (len === 16 && code === CANCEL_REQUEST) { c.inbox = Buffer.alloc(0); c.socket.end(); return; } // nothing to signal: PGlite runs one message to its end
        if (code !== PROTOCOL_3 || len < 8 || len > 10_000) { this.log(`bridge: connection ${c.id} did not speak the PostgreSQL protocol`); c.socket.destroy(); return; }
        if (c.inbox.length < len) return;
        c.frames.push(new Uint8Array(c.inbox.subarray(0, len)));
        c.inbox = c.inbox.subarray(len);
        c.started = true;
        continue;
      }
      if (c.inbox.length < 5) return;
      const len = 1 + c.inbox.readInt32BE(1);
      if (len < 5) { c.socket.destroy(); return; }
      if (c.inbox.length < len) return;
      const type = c.inbox[0];
      const frame = new Uint8Array(c.inbox.subarray(0, len));
      c.inbox = c.inbox.subarray(len);
      if (type === 0x58) { c.socket.end(); return; } // Terminate: this connection is leaving — PGlite's one session stays
      c.frames.push(frame);
    }
  }

  /** Run this connection's waiting messages if the session is free or already its own. */
  private pump(c: Conn) {
    if (c.running || c.closed || !c.frames.length) return;
    if (this.holder && this.holder !== c) {
      if (!this.waiters.includes(c)) { this.waiters.push(c); c.waitingSince = Date.now(); }
      return;
    }
    this.holder = c;
    c.waitingSince = 0;
    c.running = true;
    void this.run(c);
  }

  private async run(c: Conn) {
    try {
      while (c.frames.length && !c.closed) {
        const frame = c.frames.shift()!;
        c.ready = null;
        await this.db.runExclusive(() => this.db.execProtocolRawStream(frame, { onRawData: (data) => this.answer(c, data) }));
        if (c.ready === 0x49) { // 'I': the backend is idle — the session is free for whoever is next
          c.running = false;
          this.release(c);
          return;
        }
      }
    } catch (e) {
      const why = String((e as Error)?.message ?? e);
      this.log(`bridge: the database failed on a message of connection ${c.id}: ${why}`);
      c.closed = true; c.frames = [];
      c.socket.destroy();
      if (/program terminated|exit\(|closed/i.test(why) || this.db.closed) { this.opts.onFatal?.(why); return; }
    }
    c.running = false;
    // out of messages mid-transaction or mid-statement: the session stays this connection's until it sends the rest
    if (c.closed) await this.abandon(c);
  }

  /** Forward the backend's bytes and note a ReadyForQuery ('Z', length 5, one status byte). */
  private answer(c: Conn, data: Uint8Array) {
    if (!c.closed) c.socket.write(Buffer.from(data)); // a copy: PGlite reuses its buffer
    let i = 0;
    while (i < data.length) {
      if (c.skip > 0) {
        const n = Math.min(c.skip, data.length - i);
        if (c.head[0] === 0x5a && c.skip === 1) c.ready = data[i]!; // the status byte is the only body byte of 'Z'
        c.skip -= n; i += n;
        continue;
      }
      c.head[c.headLen++] = data[i++]!;
      if (c.headLen === 5) { c.skip = c.head.readInt32BE(1) - 4; c.headLen = 0; if (c.skip < 0) c.skip = 0; }
    }
  }

  /** The holder finished cleanly: hand the session to the next connection (itself again only after the others). */
  private release(c: Conn) {
    if (this.holder === c) this.holder = null;
    if (c.frames.length && !c.closed && !this.waiters.includes(c)) { this.waiters.push(c); c.waitingSince = Date.now(); }
    this.next();
  }
  private next() {
    while (!this.holder && this.waiters.length) {
      const n = this.waiters.shift()!;
      if (!n.closed) this.pump(n);
    }
  }

  private gone(c: Conn) {
    c.closed = true; c.frames = [];
    this.conns.delete(c);
    this.waiters = this.waiters.filter((w) => w !== c);
    if (this.holder === c && !c.running) void this.abandon(c);
  }

  /** A connection left while it owned the session: undo what it had open so the next one starts clean. */
  private async abandon(c: Conn) {
    if (this.holder !== c) return;
    await this.resetSession();
    this.holder = null;
    this.next();
  }
  private async resetSession() {
    try {
      await this.db.runExclusive(() => this.db.execProtocolRawStream(SYNC, { onRawData: () => {} })); // ends a half-sent statement
      if (this.db.isInTransaction()) await this.db.exec("rollback");
    } catch (e) { this.log(`bridge: could not reset the database session: ${(e as Error)?.message ?? e}`); }
  }

  /** In development this is how a query made outside an open transaction shows itself (docs/24 §3.3b). */
  private warnWaiters() {
    const now = Date.now();
    for (const w of this.waiters) {
      if (w.waitingSince && now - w.waitingSince > WAIT_WARNING_MS) {
        this.log(`bridge: connection ${w.id} has waited ${Math.round((now - w.waitingSince) / 1000)} s for the database — connection ${this.holder?.id ?? "?"} is holding a transaction open`);
        w.waitingSince = now; // say it again in another 15 s, not every 5
      }
    }
  }
}
