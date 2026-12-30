/**
 * docs/26 — the MCP wire protocol: JSON-RPC 2.0 over stateless Streamable HTTP. One message or a small batch in,
 * plain JSON out; no sessions, no server push. Pure — the tools and the auth come from the caller, so this file is
 * tested without a database.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MAX_BATCH = 20;
/** Text a tool may return; above it the result is cut and the model is told to narrow the query. */
export const MAX_RESULT_CHARS = 60_000;

export const ERR = { parse: -32700, invalidRequest: -32600, resourceNotFound: -32002, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

export type JsonSchema = Record<string, unknown>;
export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string };
  /** MCP Apps: `ui.resourceUri` = the form that shows this tool's result. */
  _meta?: Record<string, unknown>;
};
/** An HTML view an app may show inside the chat (MCP Apps, `io.modelcontextprotocol/ui`). */
export type UiResource = { uri: string; name: string; description: string; html: string };
export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const UI_MIME = "text/html;profile=mcp-app";
export type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

export type McpServer = {
  info: { name: string; title: string; version: string; websiteUrl?: string };
  instructions: () => string;
  listTools: () => ToolDef[];
  listResources?: () => UiResource[];
  readResource?: (uri: string) => UiResource | null;
  /** Unknown tool → null (a protocol error); anything else is a result, `isError` for failures the model should read. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult | null>;
};

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: unknown };
type Reply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const fail = (id: Reply["id"], code: number, message: string): Reply => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: Reply["id"], result: unknown): Reply => ({ jsonrpc: "2.0", id, result });

function isRpc(m: unknown): m is Rpc {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const r = m as Record<string, unknown>;
  if (r.jsonrpc !== "2.0" || typeof r.method !== "string") return false;
  return !("id" in r) || r.id === null || typeof r.id === "string" || typeof r.id === "number";
}

/** A JSON-RPC response sent to us (result / error, no method) — the spec says accept it with 202. */
function isClientResponse(m: unknown): boolean {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const r = m as Record<string, unknown>;
  return r.jsonrpc === "2.0" && !("method" in r) && ("result" in r || "error" in r) && "id" in r;
}

/** A moment as the business's wall clock with its offset ("2026-11-25T01:10:00+05:30"), so its day is the business's day. */
export function localIso(at: Date, timeZone: string): string {
  if (Number.isNaN(at.getTime())) return "";
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(at).map((x) => [x.type, x.value]));
    const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    const off = Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
    const two = (n: number) => String(Math.abs(n)).padStart(2, "0");
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off < 0 ? "-" : "+"}${two(Math.trunc(off / 60))}:${two(off % 60)}`;
  } catch { return at.toISOString(); } // an unknown zone name
}

/**
 * A tool's text, cut at MAX_RESULT_CHARS with a hint to narrow it. With `timeZone`, timestamps are written in the
 * business's time (the instructions promise its dates; a UTC "…Z" puts a bill made before 05:30 in India on the day before).
 */
export function textResult(value: unknown, isError = false, timeZone?: string | null): ToolResult {
  const inZone = timeZone ? function (this: unknown, key: string, v: unknown) {
    const raw = (this as Record<string, unknown>)[key]; // `v` is already the Date's toJSON() text
    return raw instanceof Date ? localIso(raw, timeZone) : v;
  } : undefined;
  let text = typeof value === "string" ? value : JSON.stringify(value, inZone, 1);
  if (text.length > MAX_RESULT_CHARS) {
    text = `${text.slice(0, MAX_RESULT_CHARS)}\n…[cut: the result was ${text.length.toLocaleString("en")} characters. Narrow it — a shorter period, a search term, a filter or the next page.]`;
  }
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

export function negotiateVersion(asked: unknown): string {
  return typeof asked === "string" && (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
}

/** One message → its reply; null for a notification (no id). */
export async function handleMessage(server: McpServer, msg: unknown, onError?: (e: unknown) => void): Promise<Reply | null> {
  if (isClientResponse(msg)) return null; // a reply to something we never ask: nothing to answer (202)
  if (!isRpc(msg)) return fail(null, ERR.invalidRequest, "Invalid JSON-RPC request");
  const isNotification = !("id" in msg) || msg.id === undefined;
  const id = msg.id ?? null;
  const params = (msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? msg.params : {}) as Record<string, unknown>;
  if (isNotification) return null; // notifications/initialized, notifications/cancelled … nothing to answer
  try {
    switch (msg.method) {
      case "initialize":
        return ok(id, {
          protocolVersion: negotiateVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false }, ...(server.listResources?.().length ? { resources: { listChanged: false }, extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME] } } } : {}) },
          serverInfo: server.info,
          instructions: server.instructions(),
        });
      case "ping": return ok(id, {});
      case "tools/list": return ok(id, { tools: server.listTools() });
      case "tools/call": {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== "string") return fail(id, ERR.invalidParams, "tools/call needs a tool name");
        if (!args || typeof args !== "object" || Array.isArray(args)) return fail(id, ERR.invalidParams, "Tool arguments must be an object");
        const res = await server.callTool(name, args as Record<string, unknown>);
        return res ? ok(id, res) : fail(id, ERR.invalidParams, `Unknown tool: ${name}`);
      }
      case "resources/list": return ok(id, { resources: (server.listResources?.() ?? []).map((r) => ({ uri: r.uri, name: r.name, description: r.description, mimeType: UI_MIME })) });
      case "resources/read": {
        const r = typeof params.uri === "string" ? server.readResource?.(params.uri) : null;
        if (!r) return fail(id, ERR.resourceNotFound, "Resource not found");
        // no csp domains: the form loads nothing and calls nobody but the chat app it sits in
        return ok(id, { contents: [{ uri: params.uri, mimeType: UI_MIME, text: r.html, _meta: { ui: { prefersBorder: true } } }] });
      }
      case "resources/templates/list": return ok(id, { resourceTemplates: [] });
      case "prompts/list": return ok(id, { prompts: [] });
      case "logging/setLevel": return ok(id, {});
      case "completion/complete": return ok(id, { completion: { values: [], hasMore: false } });
      default: return fail(id, ERR.methodNotFound, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    onError?.(e);
    return fail(id, ERR.internal, "Internal error"); // details go to the log, never to the client
  }
}

/** A POST body → HTTP status + JSON (null = 202, nothing to send). Batches run one after another, up to MAX_BATCH. */
export async function handleBody(server: McpServer, body: unknown, onError?: (e: unknown) => void): Promise<{ status: number; json: unknown }> {
  if (Array.isArray(body)) {
    if (!body.length) return { status: 400, json: fail(null, ERR.invalidRequest, "Empty batch") };
    if (body.length > MAX_BATCH) return { status: 400, json: fail(null, ERR.invalidRequest, `Batch too large: at most ${MAX_BATCH} messages`) };
    const replies: Reply[] = [];
    for (const m of body) { const r = await handleMessage(server, m, onError); if (r) replies.push(r); }
    return replies.length ? { status: 200, json: replies } : { status: 202, json: null };
  }
  const r = await handleMessage(server, body, onError);
  return r ? { status: 200, json: r } : { status: 202, json: null };
}
