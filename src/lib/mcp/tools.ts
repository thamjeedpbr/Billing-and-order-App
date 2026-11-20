import "server-only";
import { z, type ZodType } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { can, ForbiddenError, ReadOnlyError, READ_ONLY_MESSAGE, UnauthenticatedError, type Session } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { localDate } from "@/lib/reports/range";
import { textResult, type JsonSchema, type McpServer, type ToolDef, type ToolResult } from "./protocol";
import { allowedEntries, catalogEntry, CATALOG, gate, type Access } from "./catalog";
import { fetchRecord, RECORD_TYPES, searchRecords, visibleTypes } from "./records";
import { PERIODS } from "./periods";
import { runMcpReport, visibleReports } from "./reports";
import { serverInstructions } from "./instructions";

/**
 * docs/26 — the connector's tools. Few and generic: search → fetch to look a record up, run_report for any number,
 * list_actions → describe_action → call_action for everything else. Built per request for one user and connection,
 * so tools/list already shows only what this user may reach.
 */
export type ToolContext = { session: Session; access: Access; connectionName: string; baseUrl: string };
export type AuditRow = { tool: string; target: string | null; isError: boolean; error: string | null; durationMs: number };

/** Zod → the JSON Schema a client shows the model: input side (defaults optional), no $schema line. */
export function jsonSchema(schema: ZodType): JsonSchema {
  const j = z.toJSONSchema(schema, { target: "draft-7", io: "input", unrepresentable: "any" }) as JsonSchema;
  delete j.$schema;
  return j;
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

const READ = { readOnlyHint: true, openWorldHint: false } as const;

type Tool = { def: ToolDef; input: ZodType<Record<string, unknown>>; run: (a: Record<string, unknown>) => Promise<{ value: unknown; target?: string | null; isError?: boolean }> };

export function buildServer(ctx: ToolContext, audit: (row: AuditRow) => void): McpServer {
  const { session, access } = ctx;
  const types = visibleTypes(session);
  const reports = visibleReports(session, access);

  const tools: Tool[] = [];
  const add = <S extends z.ZodObject>(def: Omit<ToolDef, "inputSchema">, input: S, run: (a: z.output<S>) => Promise<{ value: unknown; target?: string | null; isError?: boolean }>) =>
    tools.push({ def: { ...def, inputSchema: jsonSchema(input) }, input: input as unknown as ZodType<Record<string, unknown>>, run: run as Tool["run"] });

  add({ name: "get_current_user", title: "Who am I", annotations: READ,
    description: "Who you act as: the user, their roles, the business, its currency and time zone, today's date there, the locations they work in, whether this connection may make changes, and their permissions. Call it once at the start." },
  z.object({}), async () => ({ value: await currentUser(ctx) }));

  if (types.length) add({ name: "search", title: "Search records", annotations: READ,
    description: `Find records by name, phone, bill / job number, SKU or IMEI. Returns ids like "sale:12" for fetch. Types you can search: ${types.join(", ")}.` },
  z.object({ query: z.string().trim().min(1).max(100).describe("What to look for"), types: z.array(z.enum(types as [string, ...string[]])).optional().describe("Only these types; default all") }),
  async (a) => {
    const r = await searchRecords(session, access, a.query, a.types, ctx.baseUrl);
    return { value: { results: r.results, ...(r.results.length ? {} : { hint: "Nothing found. Try part of the name, the mobile number without the country code, or the number as printed on the bill." }) }, target: a.types?.join(",") ?? "all" };
  });

  if (types.length) add({ name: "fetch", title: "Fetch a record", annotations: READ,
    description: `The full details of one record by its id from search ("type:number"), with its link in the app. Types: ${types.join(", ")}.` },
  z.object({ id: z.string().trim().min(1).max(40).describe('e.g. "sale:12", "customer:7", "repair:31"') }),
  async (a) => {
    const r = await fetchRecord(session, access, a.id, ctx.baseUrl);
    return "error" in r ? { value: r.error, target: a.id.split(":")[0] ?? null, isError: true } : { value: { id: a.id, title: r.title, url: r.url, record: r.record }, target: a.id.split(":")[0] ?? null };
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

  add({ name: "list_actions", title: "List actions", annotations: READ,
    description: "Every action you may run for this user with call_action — filtered lists (by date, customer, status, tab …) of sales, purchases, stock, expenses, repairs and more. Optional filter word." + (access === "read" ? " This connection is read only." : "") },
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
    return { value: { name: e.name, kind: e.kind, description: e.description, input: jsonSchema(e.input) }, target: a.name };
  });

  add({ name: "call_action", title: "Run an action", annotations: access === "read" ? READ : { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: "Run one action from list_actions as this user, with `input` as describe_action shows it. Lists are paged: pass `page` and say when a list was cut short." + (access === "read" ? " This connection is read only: only read actions run." : "") },
  z.object({ name: z.string().trim().max(60), input: z.record(z.string(), z.unknown()).optional() }),
  async (a) => {
    const e = catalogEntry(a.name);
    if (!e) return { value: `No action "${a.name}". Call list_actions for the names — never guess one.`, target: a.name, isError: true };
    const why = gate(session, access, e);
    if (why) return { value: why, target: a.name, isError: true };
    const parsed = e.input.safeParse(stripOverrides(a.input ?? {}));
    if (!parsed.success) return { value: `The input doesn't fit ${a.name}. Fix these and call again (describe_action shows every field):\n${issues(parsed.error)}`, target: a.name, isError: true };
    const out = await e.run(session, parsed.data);
    const failed = !!out && typeof out === "object" && "error" in out;
    return { value: out, target: a.name, isError: failed };
  });

  return {
    info: { name: "billing-and-order", title: "Billing & Order", version: "1.0.0" },
    instructions: () => serverInstructions({ access, connectionName: ctx.connectionName }),
    listTools: () => tools.map((t) => t.def),
    async callTool(name, args) {
      const t = tools.find((x) => x.def.name === name);
      if (!t) return null;
      const started = Date.now();
      let target: string | null = null, isError = false, error: string | null = null;
      try {
        const parsed = t.input.safeParse(args);
        if (!parsed.success) { isError = true; error = "invalid arguments"; return textResult(`Arguments don't fit ${name}:\n${issues(parsed.error)}`, true); }
        const r = await t.run(parsed.data);
        target = r.target ?? null; isError = !!r.isError;
        if (isError) error = shortError(r.value);
        return textResult(r.value, isError);
      } catch (e) {
        isError = true;
        const text = errorText(e);
        error = text.slice(0, 200);
        return textResult(text, true) satisfies ToolResult;
      } finally {
        audit({ tool: name, target, isError, error, durationMs: Date.now() - started });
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
