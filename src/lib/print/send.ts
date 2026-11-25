import "server-only";
import net from "node:net";

/**
 * Send bytes to a network thermal printer (raw TCP, "JetDirect" port 9100). Resolves when the printer has taken them;
 * rejects with a staff-readable reason (off, wrong IP, cable out) after `timeoutMs`.
 */
/** Does this machine reach the printer's port right now? (a quick connect, nothing sent) */
export function printerReachable(host: string, port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (ok: boolean) => { if (done) return; done = true; sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once("error", () => finish(false));
    sock.once("connect", () => finish(true));
  });
}

export function sendToPrinter(host: string, port: number, data: Uint8Array, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (err?: Error) => { if (done) return; done = true; sock.destroy(); if (err) reject(err); else resolve(); };
    sock.setTimeout(timeoutMs, () => finish(new Error(`Printer ${host}:${port} did not answer — is it on and connected?`)));
    sock.once("error", (e: NodeJS.ErrnoException) =>
      finish(new Error(e.code === "ECONNREFUSED" ? `Printer ${host}:${port} refused the connection — check the port` : `Printer ${host}:${port} can't be reached (${e.code ?? e.message})`)));
    sock.once("connect", () => sock.end(Buffer.from(data), () => finish()));
  });
}
