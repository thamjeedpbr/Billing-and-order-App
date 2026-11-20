/**
 * docs/26 — the MCP wire protocol: JSON-RPC 2.0 over stateless Streamable HTTP. One message or a small batch in,
 * plain JSON out; no sessions, no server push. Pure — the tools and the auth come from the caller, so this file is
 * tested without a database.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MAX_BATCH = 20;
/** Text a tool may return; above it the result is cut and the model is told to narrow the query. */
export const MAX_RESULT_CHARS = 60_000;

export const ERR = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

export type JsonSchema = Record<string, unknown>;
export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string };
};
export type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

export type McpServer = {
  info: { name: string; title: string; version: string; websiteUrl?: string };
  instructions: () => string;
  listTools: () => ToolDef[];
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

/** A tool's text, cut at MAX_RESULT_CHARS with a hint to narrow it. */
export function textResult(value: unknown, isError = false): ToolResult {
  let text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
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
          capabilities: { tools: { listChanged: false } },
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
      case "resources/list": return ok(id, { resources: [] });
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
