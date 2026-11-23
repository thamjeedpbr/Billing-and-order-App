import "server-only";
import { z, type ZodType } from "zod";
import { and, desc, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { can, ForbiddenError, ReadOnlyError, READ_ONLY_MESSAGE, UnauthenticatedError, type Session } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { localDate } from "@/lib/reports/range";
import { textResult, type JsonSchema, type McpServer, type ToolDef, type ToolResult } from "./protocol";
import { allowedEntries, catalogEntry, CATALOG, gate, type Access, type CatalogEntry } from "./catalog";
import { fetchRecord, RECORD_TYPES, searchRecords, visibleTypes } from "./records";
import { PERIODS } from "./periods";
import { runMcpReport, visibleReports } from "./reports";
import { serverInstructions } from "./instructions";
import { sha256Hex } from "./tokens";

/**
 * docs/26 — the connector's tools. Few and generic: search → fetch to look a record up, run_report for any number,
 * list_actions → describe_action → call_action for everything else. Built per request for one user and connection,
 * so tools/list already shows only what this user may reach.
 */
export type ToolContext = { session: Session; access: Access; connectionName: string; connectionId: number; baseUrl: string };
export type AuditRow = { tool: string; target: string | null; isError: boolean; error: string | null; durationMs: number; inputHash?: string | null; result?: string | null };

/** A write that succeeded with exactly this input on this connection is not made again within this many minutes. */
export const REPEAT_WINDOW_MIN = 10;

/** Zod → the JSON Schema a client shows the model: input side (defaults optional), no $schema line. */
export function jsonSchema(schema: ZodType): JsonSchema {
  const j = z.toJSONSchema(schema, { target: "draft-7", io: "input", unrepresentable: "any" }) as JsonSchema;
  delete j.$schema;
  return j;
}

/** What describe_action shows: the entry's own display, else its input schema without the hidden fields. */
export function shownSchema(e: Pick<CatalogEntry, "input" | "hide" | "display">): JsonSchema {
  const j = (e.display ? e.display() : jsonSchema(e.input)) as JsonSchema;
  for (const path of e.hide ?? []) dropPath(j, path.split("."));
  return j;
}
function dropPath(node: unknown, path: string[]): void {
  if (!node || typeof node !== "object") return;
  const n = node as { properties?: Record<string, unknown>; required?: string[]; items?: unknown; anyOf?: unknown[]; oneOf?: unknown[] };
  for (const alt of [...(n.anyOf ?? []), ...(n.oneOf ?? [])]) dropPath(alt, path);
  if (n.items) return dropPath(n.items, path);
  const [head, ...rest] = path;
  if (!head || !n.properties) return;
  if (!rest.length) { delete n.properties[head]; if (n.required) n.required = n.required.filter((r) => r !== head); return; }
  dropPath(n.properties[head], rest);
}

/** Validation issues as "field: message" lines the model can fix. */
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`).join("\n");

/** A thrown error → text the model can act on; anything unexpected is logged and never shown. */
function errorText(e: unknown): string {
  if (e instanceof ReadOnlyError) return READ_ONLY_MESSAGE;
  if (e instanceof ForbiddenError) return `Your role lacks the permission ${e.permission}. An admin can grant it in Settings › Roles.`;
  if (e instanceof UnauthenticatedError) return "The signed-in user is no longer allowed to sign in. Ask them to reconnect the assistant.";
  if (e instanceof AppError) return e.message;
  console.error("[mcp] tool failed", e);
  return "Something went wrong on the server. Try again; if it keeps failing, tell the user.";
}

// every tool states all three hints (the ChatGPT plugin review asks for explicit booleans)
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
/** call_action on a Read & write connection: it can make bills, payments, stock moves — hard to undo, so destructive. */
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

type Ran = { value: unknown; target?: string | null; isError?: boolean; inputHash?: string | null; result?: string | null };
type Tool = { def: ToolDef; input: ZodType<Record<string, unknown>>; run: (a: Record<string, unknown>) => Promise<Ran> };

export function buildServer(ctx: ToolContext, audit: (row: AuditRow) => void): McpServer {
  const { session, access } = ctx;
  const made: AuditRow[] = []; // this request's writes, for the repeat check within one batch
  const types = visibleTypes(session);
  const reports = visibleReports(session, access);

  const tools: Tool[] = [];
  const add = <S extends z.ZodObject>(def: Omit<ToolDef, "inputSchema">, input: S, run: (a: z.output<S>) => Promise<Ran>) =>
    tools.push({ def: { ...def, inputSchema: jsonSchema(input) }, input: input as unknown as ZodType<Record<string, unknown>>, run: run as Tool["run"] });

  add({ name: "get_current_user", title: "Who am I", annotations: READ,
    description: "Who you act as: the user, their roles, the business, its currency and time zone, today's date there, the locations they work in, whether this connection may make changes, and their permissions. Call it once at the start." },
  z.object({}), async () => ({ value: await currentUser(ctx) }));

  if (types.length) add({ name: "search", title: "Search records", annotations: READ,
    description: `Find records by name, phone, bill / job number, SKU or IMEI. Returns ids like "sale:12" for fetch. Types you can search: ${types.join(", ")}.` },
  z.object({ query: z.string().trim().min(1).max(100).describe("What to look for"), types: z.array(z.enum(types as [string, ...string[]])).optional().describe("Only these types; default all") }),
  async (a) => {
    const r = await searchRecords(session, access, a.query, a.types, ctx.baseUrl);
    return { value: {
      results: r.results,
      ...(r.results.length ? {} : { hint: "Nothing found. Try part of the name, the mobile number without the country code, or the number as printed on the bill." }),
      // say what wasn't looked at, so "nothing found" isn't taken as "doesn't exist"
      ...(r.skipped.length ? { not_searched: `This user's role can't see: ${r.skipped.join(", ")}` } : {}),
    }, target: a.types?.join(",") ?? "all" };
  });

  if (types.length) add({ name: "fetch", title: "Fetch a record", annotations: READ,
    description: `The full details of one record by its id from search ("type:number"), with its link in the app. Types: ${types.join(", ")}.` },
  z.object({ id: z.string().trim().min(1).max(40).describe('e.g. "sale:12", "customer:7", "repair:31"') }),
  async (a) => {
    const r = await fetchRecord(session, access, a.id, ctx.baseUrl);
    return "error" in r ? { value: r.error, target: a.id.split(":")[0] ?? null, isError: true } : { value: { id: a.id, title: r.title, url: r.url, metadata: { type: a.id.split(":")[0] }, record: r.record }, target: a.id.split(":")[0] ?? null };
  });

  if (reports.length) add({ name: "run_report", title: "Run a report", annotations: READ,
    description: "ANY question about numbers — sales, profit, tax, stock and its value, who owes what, payments, expenses, staff performance. Pick the report, give `period` or start_date/end_date (YYYY-MM-DD, the business's dates). The reply says the exact dates used: always tell the user. If one report doesn't answer it, run another.\n\nReports:\n"
      + reports.map((r) => `- ${r.key}: ${r.title}${r.dated ? "" : " (no dates: as of now)"}${r.views?.length ? ` [views: ${r.views.map((v) => v.value).join(", ")}]` : ""}`).join("\n") },
  z.object({
    report: z.enum(reports.map((r) => r.key) as [string, ...string[]]),
    period: z.enum(PERIODS).optional().describe("Default last_30_days. Weeks start on Monday; this_fy / last_fy follow the business's financial year."),
    start_date: z.string().optional().describe("YYYY-MM-DD, with end_date; wins over period"),
    end_date: z.string().optional(),
    location_id: z.coerce.number().int().positive().optional().describe("One location (ids from get_current_user); default all of yours"),
    view: z.string().max(40).optional().describe("One of the report's views, when it has them"),
    filters: z.record(z.string(), z.string().max(60)).optional().describe("Extra report options; the reply lists the ones a report takes"),
  }),
  async (a) => {
    const v = await runMcpReport(session, access, a);
    return { value: v, target: `report:${a.report}`, isError: "error" in v };
  });

  // some apps drop the `instructions` from initialize; this gives the same guide on demand
  add({ name: "get_help", title: "How to use Billing & Order", annotations: READ,
    description: "How this connector works: which tool to use for what, the rules for changes, and the common jobs. Call it if you are unsure how to do something." },
  z.object({}), async () => ({ value: serverInstructions({ access, connectionName: ctx.connectionName }) }));

  add({ name: "list_actions", title: "List actions", annotations: READ,
    description: "Every action you may run for this user with call_action — filtered lists (by date, customer, status, tab …) of sales, purchases, stock, expenses, repairs and more" + (access === "write" ? ", and the changes this user may make (kind: write): customers, products, bills, payments, purchases, expenses, stock moves, orders, repair jobs, rentals, used phones" : "") + ". Optional filter word." + (access === "read" ? " This connection is read only." : "") },
  z.object({ filter: z.string().trim().max(40).optional() }),
  async (a) => {
    const f = a.filter?.toLowerCase();
    const list = allowedEntries(session, access).filter((e) => !f || e.name.includes(f) || e.description.toLowerCase().includes(f));
    return { value: { actions: list.map((e) => ({ name: e.name, kind: e.kind, permission: e.permission.join(" | "), description: e.description })), ...(list.length ? {} : { hint: "Nothing matches; call it again without a filter." }) } };
  });

  add({ name: "describe_action", title: "Describe an action", annotations: READ,
    description: "The fields an action takes (JSON Schema, from the app's own validation). Call it before call_action." },
  z.object({ name: z.string().trim().max(60) }),
  async (a) => {
    const e = catalogEntry(a.name);
    if (!e) return { value: `No action "${a.name}". Call list_actions for the names.`, target: a.name, isError: true };
    const why = gate(session, access, e);
    if (why) return { value: why, target: a.name, isError: true };
    return { value: { name: e.name, kind: e.kind, description: e.description, input: shownSchema(e), ...(e.kind === "write" ? { to_run: "Show the user a summary of this change, wait for a clear yes, then call_action with confirmed: true." } : {}) }, target: a.name };
  });

  add({ name: "call_action", title: "Run an action", annotations: access === "read" ? READ : WRITE,
    description: "Run one action from list_actions as this user, with `input` as describe_action shows it. Lists are paged: pass `page` and say when a list was cut short." + (access === "read" ? " This connection is read only: only read actions run." : " A change (kind: write) runs only with confirmed: true, after the user said yes to your summary of exactly this change; one yes, one call.") },
  z.object({
    name: z.string().trim().max(60), input: z.record(z.string(), z.unknown()).optional(),
    confirmed: z.boolean().optional().describe("Changes only: true once the user has said yes to your summary of exactly this change"),
    repeat: z.boolean().optional().describe(`Changes only: true when the user really wants the same change made again within ${REPEAT_WINDOW_MIN} minutes`),
  }),
  async (a) => {
    const e = catalogEntry(a.name);
    if (!e) return { value: `No action "${a.name}". Call list_actions for the names — never guess one.`, target: a.name, isError: true };
    const why = gate(session, access, e);
    if (why) return { value: why, target: a.name, isError: true };
    const sent = e.prepare ? e.prepare(stripOverrides(a.input ?? {})) : stripOverrides(a.input ?? {});
    const parsed = e.input.safeParse(sent);
    if (!parsed.success) return { value: `The input doesn't fit ${a.name}. Fix these and call again (describe_action shows every field):\n${issues(parsed.error)}`, target: a.name, isError: true };
    const input = e.raw ? sent : parsed.data; // a write's action parses its input itself, once
    if (e.kind !== "write") {
      const out = await e.run(session, input);
      return { value: out, target: a.name, isError: !!out && typeof out === "object" && "error" in out };
    }

    if (a.confirmed !== true) return { value: `${a.name} changes data, so it was NOT run. Show the user a short summary of exactly what will change (who, items with quantity and price, totals, payment account, status), wait for a clear yes, then call again with confirmed: true.`, target: a.name, isError: true };
    const inputHash = await sha256Hex(`${a.name}\n${stableJson(input)}`);
    if (!a.repeat) {
      const prev = made.find((r) => r.inputHash === inputHash) ?? await priorWrite(ctx.connectionId, inputHash);
      if (prev) return { value: `Not run again: exactly this ${a.name} already succeeded${prev.result ? ` (${prev.result})` : ""} a few minutes ago. Don't repeat a change; check it with fetch. If the user really wants a second one, call again with repeat: true.`, target: a.name, isError: true };
    }
    const out = await e.run(session, input) as { error?: unknown; ref?: string };
    if (out && typeof out === "object" && "error" in out) return { value: out, target: a.name, isError: true };
    const row = { inputHash, result: out?.ref ?? null };
    made.push({ tool: "call_action", target: a.name, isError: false, error: null, durationMs: 0, ...row });
    return { value: out, target: a.name, ...row };
  });

  return {
    info: { name: "billing-and-order", title: "Billing & Order", version: "1.0.0", websiteUrl: ctx.baseUrl },
    instructions: () => serverInstructions({ access, connectionName: ctx.connectionName }),
    listTools: () => tools.map((t) => t.def),
    async callTool(name, args) {
      const t = tools.find((x) => x.def.name === name);
      if (!t) return null;
      const started = Date.now();
      let target: string | null = null, isError = false, error: string | null = null, inputHash: string | null = null, result: string | null = null;
      try {
        const parsed = t.input.safeParse(args);
        if (!parsed.success) { isError = true; error = "invalid arguments"; return textResult(`Arguments don't fit ${name}:\n${issues(parsed.error)}`, true); }
        const r = await t.run(parsed.data);
        target = r.target ?? null; isError = !!r.isError; inputHash = r.inputHash ?? null; result = r.result ?? null;
        if (isError) error = shortError(r.value);
        return textResult(r.value, isError);
      } catch (e) {
        isError = true;
        const text = errorText(e);
        error = text.slice(0, 200);
        return textResult(text, true) satisfies ToolResult;
      } finally {
        audit({ tool: name, target, isError, error, durationMs: Date.now() - started, inputHash, result });
      }
    },
  };
}

/** The checked action is the action that runs: no method-override style fields ride along in the input. */
function stripOverrides(input: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) if (!/^_/.test(k)) out[k] = v;
  return out;
}

/** JSON with keys sorted, so the same input always hashes the same. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object" && !(v instanceof Date)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** The same write, successful, on this connection, recently? (rows of earlier requests — see recordUsage) */
async function priorWrite(connectionId: number, inputHash: string) {
  const db = await getControlDb();
  const [r] = await db.select({ result: s.aiToolCalls.result }).from(s.aiToolCalls).where(and(
    eq(s.aiToolCalls.connectionId, connectionId), isNotNull(s.aiToolCalls.inputHash), eq(s.aiToolCalls.inputHash, inputHash),
    eq(s.aiToolCalls.isError, false), gt(s.aiToolCalls.createdAt, new Date(Date.now() - REPEAT_WINDOW_MIN * 60_000)),
  )).orderBy(desc(s.aiToolCalls.createdAt)).limit(1);
  return r ?? null;
}

const shortError = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" && "error" in v ? String((v as { error: unknown }).error) : "error").slice(0, 200);

async function currentUser(ctx: ToolContext) {
  const { session } = ctx;
  const b = session.business!;
  const db = await getDb();
  const allLocations = session.permissions.has("location.access_all") && !session.denied.has("location.access_all");
  const [locations, roles] = await Promise.all([
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations)
      .where(allLocations ? eq(s.locations.businessId, b.id) : and(eq(s.locations.businessId, b.id), inArray(s.locations.id, session.locationIds.length ? session.locationIds : [-1]))),
    db.select({ name: s.roles.name }).from(s.userRoles).innerJoin(s.roles, eq(s.roles.id, s.userRoles.roleId)).where(eq(s.userRoles.userId, session.user.id)),
  ]);
  const tz = b.timeZone ?? "Asia/Kolkata";
  // effective = role ∩ modules ∩ plan, minus deny overrides — exactly what can() answers
  const permissions = [...session.permissions].filter((p) => can(session, p)).sort();
  return {
    user: { id: session.user.id, name: `${session.user.firstName} ${session.user.lastName ?? ""}`.trim(), username: session.user.username, roles: roles.map((r) => r.name) },
    business: { id: b.id, name: b.name, currency: b.currencyCode, currency_symbol: b.currencySymbol, money_decimals: b.currencyPrecision, time_zone: tz, today: localDate(tz), financial_year_starts_month: b.fyStartMonth },
    locations,
    connection: { name: ctx.connectionName, access: ctx.access, can_make_changes: ctx.access === "write" && CATALOG.some((e) => e.kind === "write") },
    modules_on: Object.entries(b.enabledModules ?? {}).filter(([, v]) => v).map(([k]) => k),
    ...(session.sub?.readOnly ? { plan: READ_ONLY_MESSAGE } : {}),
    permissions,
    record_types: Object.keys(RECORD_TYPES).filter((t) => visibleTypes(session).includes(t)),
  };
}
