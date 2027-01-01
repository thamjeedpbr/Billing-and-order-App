import "server-only";
import { z, type ZodType } from "zod";
import { and, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { can, ForbiddenError, ReadOnlyError, READ_ONLY_MESSAGE, UnauthenticatedError, type Session } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { localDate } from "@/lib/reports/range";
import { atLocalDate, dayStartOf, shopDay } from "@/lib/dates";
import { jsonSchema, strayFields } from "./schema";
import { buildForm, checkReviewId, formText, REVIEW_MINUTES } from "./review";
import { REVIEW_URI, reviewResource } from "./review-widget";
import { findGuides, guideList } from "./how-to";
import { refLink } from "./activity";
import { textResult, type JsonSchema, type McpServer, type ToolDef, type ToolResult } from "./protocol";
import { allowedEntries, CATALOG, gate, isForbiddenEntry, mentionTools, toolName, toolTitle, type Access, type CatalogEntry } from "./catalog";
import { fetchRecord, RECORD_TYPES, searchRecords, visibleTypes } from "./records";
import { PERIODS } from "./periods";
import { runMcpReport, visibleReports } from "./reports";
import { serverInstructions } from "./instructions";
import { dropSecrets } from "./redact";
import { sha256Hex } from "./tokens";

export { jsonSchema };

/**
 * docs/26 — the connector's tools: search → fetch to look a record up, run_report for any number, and one tool per
 * catalog action (sales_list, contacts_create …) for everything else. Built per request for one user and connection,
 * so tools/list already shows only what this user may reach.
 */
export type ToolContext = { session: Session; access: Access; connectionName: string; connectionId: number; baseUrl: string };
export type AuditRow = { tool: string; target: string | null; isError: boolean; error: string | null; durationMs: number; inputHash?: string | null; result?: string | null };

/** A write that succeeded with exactly this input on this connection is not made again within this many minutes. */
export const REPEAT_WINDOW_MIN = 10;

/** An action tool's input schema: the entry's own display, else its input schema without the hidden fields. */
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
/** An action that changes data: bills, payments, stock moves — hard to undo, so destructive. */
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

type Ran = { value: unknown; target?: string | null; isError?: boolean; inputHash?: string | null; result?: string | null; structured?: Record<string, unknown> };
type Tool = { def: ToolDef; input: ZodType<Record<string, unknown>>; run: (a: Record<string, unknown>) => Promise<Ran>; audit?: string };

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

  add({ name: "how_to", title: "How to do something in the app", annotations: READ,
    description: "Step-by-step help for the app's own screens. Call it whenever the user asks HOW to do something (\"how do I add a product\", \"where do I close the register\"), is stuck, or asks for something no tool here can do. Give their question in English. Answer with the steps as they are, and the link; never make up a screen or a button. Without a question it lists every guide." },
  z.object({ question: z.string().trim().max(300).optional().describe("What they want to do, in a few English words") }),
  async (a) => {
    const can = (tool: string) => { const e = CATALOG.find((x) => x.name === tool); return !!e && !gate(session, access, e); };
    const found = a.question ? findGuides(session, a.question, ctx.baseUrl, can) : [];
    return { value: found.length ? { guides: found } : { ...(a.question ? { note: "No guide matches that. Say so, and offer the closest of these; don't invent steps." } : {}), topics: guideList(session) }, target: null };
  });

  // docs/26 slice 6 — a change as a filled-in form with a Save button (review.ts, review-widget.ts)
  const writable = allowedEntries(session, access).filter((e) => e.kind === "write");
  if (writable.length) {
    add({ name: "review_change", title: "Show a change to check", annotations: READ,
      _meta: { ui: { resourceUri: REVIEW_URI, visibility: ["model", "app"] }, "openai/outputTemplate": REVIEW_URI, "openai/toolInvocation/invoking": "Filling in the form…", "openai/toolInvocation/invoked": "Ready to check" },
      description: `ALWAYS use this before a change, instead of writing a summary yourself: it shows the user the change as a filled-in form, like the app's own screen, where they can correct it and press Save. Nothing is saved by calling it. Give \`action\` (the tool that would make the change) and \`input\` (the same input that tool takes, with everything the user told you; leave out what they didn't say). Then stop and wait: Save in the form makes the change by itself. Only if the user can't see a form, or says yes in the chat instead: call the action's tool once with the same input, confirmed: true and the review_id. If they ask for a correction, call this again with the full corrected input.` },
    z.object({ action: z.enum(writable.map((e) => toolName(e.name)) as [string, ...string[]]).describe("The tool that makes the change"), input: z.record(z.string(), z.unknown()).describe("The input for that tool") }),
    async (a) => {
      const e = writable.find((x) => toolName(x.name) === a.action)!;
      const given = Object.fromEntries(Object.entries(a.input).filter(([k]) => !["confirmed", "repeat", "review_id"].includes(k)));
      const stray = strayFields(shownSchema(e), stripOverrides(given));
      if (stray.length) return { value: `${a.action} has no field ${stray.map((f) => `"${f}"`).join(", ")}, so the form was not shown: that detail would be lost. Its fields: ${Object.keys((shownSchema(e) as { properties?: object }).properties ?? {}).filter((k) => !["confirmed", "repeat", "review_id"].includes(k)).join(", ")}. Look at the tool's schema and call again.`, target: e.name, isError: true };
      let input = localTimes(prepared(e, given), session);
      if (e.expand) {
        const ok = e.input.safeParse(input);
        if (!ok.success) return { value: `The input doesn't fit ${a.action}. Fix these and call again:\n${issues(ok.error)}`, target: e.name, isError: true };
        input = await e.expand(session, input);
      }
      const form = await buildForm({ session, access, entry: e, schema: shownSchema(e), input, connectionId: ctx.connectionId });
      const problems = form.problems.length ? `\n\nTo fix first:\n${form.problems.map((p) => `- ${p}`).join("\n")}` : "";
      return { target: e.name, structured: { form }, value: `${formText(form)}${problems}\n\nNOT saved yet. review_id: ${form.review_id} (one save, ${REVIEW_MINUTES} minutes).\nThe user sees this as a form with a "${form.button}" button: say only that it is ready to check, point out anything missing or to fix, and wait. If they answer yes in the chat instead, call ${a.action} with the same input, confirmed: true and this review_id.` };
    });
  }

  // docs/26 — one tool per catalog action this user may run on this connection, each with its own schema and hints
  // (ChatGPT's review: every operation exposed upfront). Logged as call_action + the action's name, which the
  // activity feed and the change counts read.
  for (const e of allowedEntries(session, access)) {
    const write = e.kind === "write";
    const shown = shownSchema(e);
    const props = (shown.properties ?? {}) as Record<string, unknown>;
    const inputSchema: JsonSchema = write ? { ...shown, type: "object", properties: { ...props,
      confirmed: { type: "boolean", description: "true once the user has said yes to your summary of exactly this change" },
      repeat: { type: "boolean", description: `true only when the user really wants the same change made again within ${REPEAT_WINDOW_MIN} minutes` },
      review_id: { type: "string", description: "From review_change, when the user checked the change there. One form saves once." },
    } } : { ...shown, type: "object" };
    tools.push({ audit: "call_action", input: z.record(z.string(), z.unknown()), run: (a) => runAction(e, a), def: {
      name: toolName(e.name), title: toolTitle(e.name), inputSchema, annotations: write ? WRITE : READ,
      // the review form's Save calls this tool itself (ChatGPT asks for its own flag beside the standard's default)
      ...(write ? { _meta: { ui: { visibility: ["model", "app"] }, "openai/widgetAccessible": true } } : {}),
      description: mentionTools(e.description)
        + ("page" in props ? " Lists are paged: pass `page` and say when a list was cut short." : "")
        + (write ? `\n\nChanges data${e.permission.length ? ` (permission ${e.permission.join(" or ")})` : ""}: first show it with review_change, where the user presses Save themselves. Call this directly, with confirmed: true and the review_id, only after a clear yes in the chat. One yes, one call.` : ""),
    } });
  }

  async function runAction(e: CatalogEntry, a: Record<string, unknown>): Promise<Ran> {
    const why = gate(session, access, e);
    if (why) return { value: why, target: e.name, isError: true };
    const { confirmed, repeat, review_id, ...given } = a; // the guard flags are the tool's, not the action's
    let sent = localTimes(prepared(e, given), session);
    const parsed = e.input.safeParse(sent);
    if (!parsed.success) return { value: `The input doesn't fit ${toolName(e.name)}. Fix these and call again (the tool's schema lists every field):\n${issues(parsed.error)}`, target: e.name, isError: true };
    let input = e.raw ? sent : parsed.data; // a write's action parses its input itself, once
    if (e.kind !== "write") {
      // lists and ledgers return whole rows too (a contact's share-link token, a rental's): the same always-hidden keys as fetch
      const out = dropSecrets(await e.run(session, input));
      return { value: out, target: e.name, isError: !!out && typeof out === "object" && "error" in out };
    }

    if (confirmed !== true) return { value: `${toolName(e.name)} changes data, so it was NOT run. Show the user a short summary of exactly what will change (who, items with quantity and price, totals, payment account, status), wait for a clear yes, then call again with confirmed: true. Best: call review_change, which shows it as a form with a Save button.`, target: e.name, isError: true };
    const reviewId = typeof review_id === "string" && review_id ? review_id : null;
    const stale = reviewId ? await checkReviewId(ctx.connectionId, e.name, reviewId) : null;
    if (stale) return { value: stale, target: e.name, isError: true };
    if (!reviewId && e.needsReview?.(sent)) return { value: `${toolName(e.name)} with a rule was NOT run: call review_change first, so the user sees every new value. After their yes call it with the review_id from there.`, target: e.name, isError: true };
    if (e.expand) { sent = await e.expand(session, sent); input = sent; }
    const inputHash = await sha256Hex(`${e.name}\n${stableJson(input)}`);
    if (repeat !== true) {
      const prev = made.find((r) => r.inputHash === inputHash) ?? await priorWrite(ctx.connectionId, inputHash);
      if (prev) return { value: `Not run again: exactly this ${toolName(e.name)} already succeeded${prev.result ? ` (${prev.result})` : ""} a few minutes ago. Don't repeat a change; check it with fetch. If the user really wants a second one, call again with repeat: true.`, target: e.name, isError: true };
    }
    // Claim this exact change before running it: the audit row priorWrite reads is only written after the reply, so
    // the same call sent twice at once (a time-out and its retry) would otherwise run twice.
    if (!(await claimWrite(ctx.connectionId, inputHash, repeat === true))) {
      return { value: `Not run again: exactly this ${toolName(e.name)} is being made right now, or was a moment ago. Wait a few seconds and check it with fetch or the list; don't send it again.`, target: e.name, isError: true };
    }
    // one form saves once, whatever was corrected in it (the input's own hash changes with every correction)
    const formHash = reviewId ? `review:${reviewId}` : null;
    const release = async () => { await releaseWrite(ctx.connectionId, inputHash); if (formHash) await releaseWrite(ctx.connectionId, formHash); };
    if (formHash && !(await claimWrite(ctx.connectionId, formHash, false, REVIEW_MINUTES * 2))) {
      await releaseWrite(ctx.connectionId, inputHash);
      return { value: `Not run again: this form was already saved. For another ${toolName(e.name)}, call review_change again.`, target: e.name, isError: true };
    }
    let out: { error?: unknown; ref?: string; url?: string };
    try { out = await e.run(session, input) as typeof out; }
    catch (err) { await release(); throw err; }
    // nothing was changed: the corrected call (or the same one, once the cause is fixed) may run
    if (out && typeof out === "object" && "error" in out) { await release(); return { value: out, target: e.name, isError: true }; }
    const row = { inputHash, result: out?.ref ?? null };
    const href = refLink(row.result)?.href;
    if (href) out = { ...out, url: ctx.baseUrl + href };
    made.push({ tool: "call_action", target: e.name, isError: false, error: null, durationMs: 0, ...row });
    return { value: out, target: e.name, ...row };
  }

  /** An action this user or connection may not run isn't listed; called anyway (a tool name from another chat), it says why. */
  function unlisted(name: string): Tool | null {
    const e = CATALOG.find((x) => toolName(x.name) === name && !isForbiddenEntry(x));
    if (!e) return null;
    return { def: { name, title: name, description: "", inputSchema: {} }, audit: "call_action", input: z.record(z.string(), z.unknown()),
      run: async () => ({ value: gate(session, access, e) ?? `${name} isn't available here.`, target: e.name, isError: true }) };
  }

  return {
    info: { name: "billing-and-order", title: "Billing & Order", version: "1.0.0", websiteUrl: ctx.baseUrl },
    instructions: () => serverInstructions({ access, connectionName: ctx.connectionName }),
    listTools: () => tools.map((t) => t.def),
    listResources: () => (writable.length ? [reviewResource()] : []),
    // a form shown by an older version keeps working: its address changes with the page, any of them gets today's page
    readResource: (uri) => (/^ui:\/\/billing\/review-[a-z0-9]+\.html$/.test(uri) ? { ...reviewResource(), uri } : null),
    async callTool(name, args) {
      const t = tools.find((x) => x.def.name === name) ?? unlisted(name);
      if (!t) return null;
      const started = Date.now();
      let target: string | null = null, isError = false, error: string | null = null, inputHash: string | null = null, result: string | null = null;
      try {
        const parsed = t.input.safeParse(args);
        if (!parsed.success) { isError = true; error = "invalid arguments"; return textResult(`Arguments don't fit ${name}:\n${issues(parsed.error)}`, true); }
        const r = await t.run(parsed.data);
        target = r.target ?? null; isError = !!r.isError; inputHash = r.inputHash ?? null; result = r.result ?? null;
        if (isError) error = shortError(r.value);
        return { ...textResult(r.value, isError, session.business?.timeZone), ...(r.structured ? { structuredContent: r.structured } : {}) };
      } catch (e) {
        isError = true;
        const text = errorText(e);
        error = text.slice(0, 200);
        return textResult(text, true) satisfies ToolResult;
      } finally {
        audit({ tool: t.audit ?? name, target, isError, error, durationMs: Date.now() - started, inputHash, result });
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

const prepared = (e: CatalogEntry, given: Record<string, unknown>) => (e.prepare ? e.prepare(stripOverrides(given)) : stripOverrides(given));

/** "2026-12-31T18:00" with no zone is the shop's clock, as the instructions promise; left alone it would be the server's. */
function localTimes<T>(v: T, session: Session): T {
  if (typeof v === "string") return (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v) ? isoOr(v, session.business?.timeZone) : v) as T;
  if (Array.isArray(v)) return v.map((x) => localTimes(x, session)) as T;
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, localTimes(x, session)])) as T;
  return v;
}
function isoOr(v: string, tz: string | null | undefined) { const d = atLocalDate(v, tz); return Number.isNaN(d.getTime()) ? v : d.toISOString(); }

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

/**
 * One caller wins a change: a row per (connection, input) that only one insert can make. A claim older than the repeat
 * window is taken over; `again` (the user asked for a second identical change) always takes it. False = someone else
 * holds it. A database that doesn't have the table yet (the code went out before its migration) doesn't block changes.
 */
async function claimWrite(connectionId: number, inputHash: string, again: boolean, minutes = REPEAT_WINDOW_MIN): Promise<boolean> {
  try {
    const db = await getControlDb();
    const got = await db.execute(sql`
      insert into ai_write_claims (connection_id, input_hash) values (${connectionId}, ${inputHash})
      on conflict (connection_id, input_hash) do update set created_at = now()
        where ${again} or ai_write_claims.created_at < now() - make_interval(mins => ${minutes})
      returning 1 as ok`);
    return got.length > 0;
  } catch (e) {
    console.error("[mcp] write claim", e instanceof Error ? e.message : e);
    return true;
  }
}
async function releaseWrite(connectionId: number, inputHash: string) {
  try { await (await getControlDb()).execute(sql`delete from ai_write_claims where connection_id = ${connectionId} and input_hash = ${inputHash}`); }
  catch (e) { console.error("[mcp] write claim", e instanceof Error ? e.message : e); }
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
    business: { id: b.id, name: b.name, currency: b.currencyCode, currency_symbol: b.currencySymbol, money_decimals: b.currencyPrecision, time_zone: tz, today: localDate(tz), shop_day: shopDay(new Date(), tz, dayStartOf(b)), day_starts_at: `${String(dayStartOf(b)).padStart(2, "0")}:00`, financial_year_starts_month: b.fyStartMonth },
    locations,
    connection: { name: ctx.connectionName, access: ctx.access, can_make_changes: ctx.access === "write" && CATALOG.some((e) => e.kind === "write") },
    modules_on: Object.entries(b.enabledModules ?? {}).filter(([, v]) => v).map(([k]) => k),
    ...(session.sub?.readOnly ? { plan: READ_ONLY_MESSAGE } : {}),
    permissions,
    record_types: Object.keys(RECORD_TYPES).filter((t) => visibleTypes(session).includes(t)),
  };
}
