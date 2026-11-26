import "../src/lib/env/load";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * docs/26 slice 2 — "Add a connector with just the URL": discovery → client registration → /oauth/authorize → the
 * consent decision → /oauth/token (PKCE) → /mcp with the access token → refresh rotation (and replay) → revocation.
 * A fresh database is made and migrated; only the Supabase sign-in is faked (`signedIn` is who the browser is).
 */
let signedIn: string | null = null;
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: signedIn ? { id: signedIn } : null } }) } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

const BASE = "https://erp.example.com";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
  return { verifier, challenge: b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))) };
}
/** next/navigation's redirect() throws; this returns where it was sending the browser. */
async function redirectOf(p: Promise<unknown>): Promise<URL> {
  try { await p; } catch (e) {
    const digest = (e as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT")) return new URL(digest.split(";")[2]!, BASE);
    throw e;
  }
  throw new Error("expected a redirect");
}

run("AI connector sign-in (OAuth 2.1)", () => {
  const name = `bo_oauth_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let s: typeof import("../src/lib/db/schema");
  let routes: {
    mcp: (r: Request) => Promise<Response>; register: (r: Request) => Promise<Response>; authorize: (r: Request) => Promise<Response>;
    token: (r: Request) => Promise<Response>; revoke: (r: Request) => Promise<Response>; prm: (r: Request) => Promise<Response>; asm: (r: Request) => Promise<Response>;
  };
  let decide: (f: FormData) => Promise<void>;
  const OWNER = crypto.randomUUID(), CLERK = crypto.randomUUID();
  let clientId = "";

  const form = (o: Record<string, string>) => new Request(`${BASE}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- OAuth/JSON-RPC replies of several shapes, checked by the assertions
  const token = async (o: Record<string, string>) => { const res = await routes.token(form({ client_id: clientId, ...o })); return { status: res.status, json: (await res.json()) as any }; };
  const me = async (access: string) => {
    const res = await routes.mcp(new Request(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${access}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_current_user", arguments: {} } }) }));
    if (res.status !== 200) return { status: res.status, value: null };
    const j = (await res.json()) as { result: { content: Array<{ text: string }> } };
    return { status: 200, value: JSON.parse(j.result.content[0]!.text) as { user: { name: string }; connection: { access: string; can_make_changes: boolean } } };
  };
  const authorize = (q: Record<string, string>) => routes.authorize(new Request(`${BASE}/oauth/authorize?${new URLSearchParams(q)}`));
  /** authorize → consent (as `who`) → code. */
  async function signIn(opts: { who?: string; access?: "read" | "write"; scope?: string; state?: string } = {}) {
    const p = await pkce();
    const res = await authorize({ response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: opts.state ?? "st-1", resource: `${BASE}/mcp`, ...(opts.scope ? { scope: opts.scope } : {}) });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/ai/connect");
    signedIn = opts.who ?? OWNER;
    const f = new FormData();
    f.set("t", to.searchParams.get("t")!); f.set("decision", "approve"); f.set("access", opts.access ?? "write");
    const back = await redirectOf(decide(f));
    return { ...p, back, ticket: to.searchParams.get("t")! };
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");

    const [biz] = await db.insert(s.businesses).values({ name: "Corner Mobiles", enabledModules: { ai: true }, timeZone: "Asia/Dubai", currencyCode: "AED", currencySymbol: "AED" }).returning();
    const [adminRole] = await db.insert(s.roles).values({ businessId: biz!.id, name: "Admin", isSystem: true }).returning();
    const [clerkRole] = await db.insert(s.roles).values({ businessId: biz!.id, name: "Clerk", isSystem: false }).returning();
    await db.insert(s.permissions).values({ key: "product.view", module: "product", action: "view", label: "product.view" } as typeof s.permissions.$inferInsert).onConflictDoNothing();
    await db.insert(s.rolePermissions).values({ roleId: clerkRole!.id, permissionKey: "product.view" } as typeof s.rolePermissions.$inferInsert);
    const [owner] = await db.insert(s.users).values({ authUserId: OWNER, businessId: biz!.id, username: "owner", firstName: "Owner" }).returning();
    const [clerk] = await db.insert(s.users).values({ authUserId: CLERK, businessId: biz!.id, username: "clerk", firstName: "Clerk" }).returning();
    await db.insert(s.userRoles).values([{ userId: owner!.id, roleId: adminRole!.id }, { userId: clerk!.id, roleId: clerkRole!.id }]);

    routes = {
      mcp: (await import("../src/app/mcp/route")).POST,
      register: (await import("../src/app/oauth/register/route")).POST,
      authorize: (await import("../src/app/oauth/authorize/route")).GET,
      token: (await import("../src/app/oauth/token/route")).POST,
      revoke: (await import("../src/app/oauth/revoke/route")).POST,
      prm: (await import("../src/app/.well-known/oauth-protected-resource/[[...path]]/route")).GET,
      asm: (await import("../src/app/.well-known/oauth-authorization-server/[[...path]]/route")).GET,
    };
    decide = (await import("../src/lib/services/oauth-consent")).decideConsent;
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("publishes where to sign in", async () => {
    const prm: unknown = await (await routes.prm(new Request(`${BASE}/.well-known/oauth-protected-resource/mcp`))).json();
    expect(prm).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
    const res = await routes.asm(new Request(`${BASE}/.well-known/oauth-authorization-server`));
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({
      issuer: BASE, authorization_endpoint: `${BASE}/oauth/authorize`, token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`, code_challenge_methods_supported: ["S256"],
    });
  });

  it("registers a client, refusing unsafe return addresses", async () => {
    const reg = (body: unknown) => routes.register(new Request(`${BASE}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const bad = await reg({ client_name: "Claude", redirect_uris: ["http://evil.example/cb"] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("invalid_redirect_uri");
    const ok = await reg({ client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] });
    expect(ok.status).toBe(201);
    const j = (await ok.json()) as { client_id: string; client_secret?: string };
    expect(j.client_id).toMatch(/^bo_cli_/);
    expect(j.client_secret).toBeUndefined();
    clientId = j.client_id;
  });

  it("checks the request before showing the consent page", async () => {
    const p = await pkce();
    const q = { response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: "s" };
    // unknown client or a return address it didn't register: shown here, never sent anywhere
    expect((await authorize({ ...q, client_id: "bo_cli_nope" })).status).toBe(400);
    expect((await authorize({ ...q, redirect_uri: "https://claude.ai/elsewhere" })).status).toBe(400);
    // an app that never finished a sign-in: errors stay on our page — anyone can register, so no open redirect
    const fresh = await authorize({ ...q, code_challenge_method: "plain" });
    expect(fresh.status).toBe(400);
    expect(fresh.headers.get("location")).toBeNull();
  });

  it("consent: not signed in → sign-in page; Don't allow → access_denied; no permission → no code", async () => {
    const p = await pkce();
    const to = new URL((await authorize({ response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: "x" })).headers.get("location")!);
    const f = new FormData();
    f.set("t", to.searchParams.get("t")!); f.set("decision", "approve");
    signedIn = null;
    expect((await redirectOf(decide(f))).pathname).toBe("/login");
    signedIn = CLERK; // role has no ai.connect
    const blocked = await redirectOf(decide(f));
    expect(blocked.pathname).toBe("/ai/connect");
    expect(blocked.searchParams.get("code")).toBeNull();
    f.set("decision", "deny");
    const denied = await redirectOf(decide(f)); // never signed in yet: a "no" stays here (open-redirect guard)
    expect(denied.pathname + denied.search).toBe("/ai/connect?denied=1");
    // a forged ticket is refused
    f.set("t", to.searchParams.get("t")!.slice(0, -2) + "xx"); f.set("decision", "approve"); signedIn = OWNER;
    expect((await redirectOf(decide(f))).searchParams.get("expired")).toBe("1");
  });

  let access = "", refresh = "";
  it("approve → code → tokens (PKCE) → /mcp as that user", async () => {
    const { back, verifier } = await signIn({ access: "write", state: "abc" });
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("abc");
    expect(back.searchParams.get("iss")).toBe(BASE);
    const code = back.searchParams.get("code")!;
    expect(code).toMatch(/^bo_mcc_/);

    const r = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CALLBACK, resource: `${BASE}/mcp` });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "read write" });
    expect(r.json.access_token).toMatch(/^bo_mca_/);
    expect(r.json.refresh_token).toMatch(/^bo_mcr_/);
    access = r.json.access_token; refresh = r.json.refresh_token;
    const who = await me(access);
    expect(who.value?.user.name).toBe("Owner");
    expect(who.value?.connection).toMatchObject({ access: "write" });
    const [conn] = await db.select().from(s.aiConnections).where((await import("drizzle-orm")).eq(s.aiConnections.type, "oauth"));
    expect(conn).toMatchObject({ name: "Claude", clientId, access: "write" });
    expect(conn!.accessTokenHash).not.toContain(access); // only hashes are stored
  });

  it("once an app has signed in, errors and a \"no\" go back to it, as the spec says", async () => {
    const p = await pkce();
    const q = { response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: "s" };
    const noPkce = new URL((await authorize({ ...q, code_challenge_method: "plain" })).headers.get("location")!);
    expect(noPkce.origin + noPkce.pathname).toBe(CALLBACK);
    expect(Object.fromEntries(noPkce.searchParams)).toMatchObject({ error: "invalid_request", state: "s", iss: BASE });
    const wrongResource = new URL((await authorize({ ...q, resource: "https://other.example/mcp" })).headers.get("location")!);
    expect(wrongResource.searchParams.get("error")).toBe("invalid_target");
    const to = new URL((await authorize(q)).headers.get("location")!);
    const f = new FormData();
    f.set("t", to.searchParams.get("t")!); f.set("decision", "deny"); signedIn = OWNER;
    expect(Object.fromEntries((await redirectOf(decide(f))).searchParams)).toMatchObject({ error: "access_denied", state: "s" });
  });

  it("refuses a wrong PKCE verifier or return address", async () => {
    const a = await signIn();
    expect((await token({ grant_type: "authorization_code", code: a.back.searchParams.get("code")!, code_verifier: (await pkce()).verifier, redirect_uri: CALLBACK })).json.error).toBe("invalid_grant");
    const b = await signIn();
    expect((await token({ grant_type: "authorization_code", code: b.back.searchParams.get("code")!, code_verifier: b.verifier, redirect_uri: "https://claude.ai/other" })).json.error).toBe("invalid_grant");
  });

  it("a read-only request stays read-only, whatever the form says", async () => {
    const { back, verifier } = await signIn({ scope: "read", access: "write" });
    const r = await token({ grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: verifier, redirect_uri: CALLBACK });
    expect(r.json.scope).toBe("read");
    expect((await me(r.json.access_token)).value?.connection).toMatchObject({ access: "read", can_make_changes: false });
  });

  it("rotates refresh tokens; the old one is allowed once more briefly, then replay closes the connection", async () => {
    const r1 = await token({ grant_type: "refresh_token", refresh_token: refresh });
    expect(r1.status).toBe(200);
    expect(r1.json.refresh_token).not.toBe(refresh);
    expect((await me(access)).status).toBe(401); // the old access token is replaced
    expect((await me(r1.json.access_token)).status).toBe(200);

    // a client that lost the answer retries with the previous token, within the grace window
    const retry = await token({ grant_type: "refresh_token", refresh_token: refresh });
    expect(retry.status).toBe(200);

    // later, the previous token again: someone copied it — the connection is closed
    const { eq } = await import("drizzle-orm");
    await db.update(s.aiConnections).set({ refreshRotatedAt: new Date(Date.now() - 120_000) }).where(eq(s.aiConnections.refreshTokenHash, await (await import("../src/lib/mcp/tokens")).sha256Hex(retry.json.refresh_token)));
    const replay = await token({ grant_type: "refresh_token", refresh_token: refresh });
    expect(replay.json.error).toBe("invalid_grant");
    expect((await me(retry.json.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: retry.json.refresh_token })).json.error).toBe("invalid_grant");
  });

  it("a code used twice closes what it was exchanged for", async () => {
    const { back, verifier } = await signIn();
    const code = back.searchParams.get("code")!;
    const first = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CALLBACK });
    expect((await me(first.json.access_token)).status).toBe(200);
    const again = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CALLBACK });
    expect(again.json.error).toBe("invalid_grant");
    expect((await me(first.json.access_token)).status).toBe(401);
  });

  it("revokes through /oauth/revoke", async () => {
    const { back, verifier } = await signIn();
    const t = await token({ grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: verifier, redirect_uri: CALLBACK });
    expect((await me(t.json.access_token)).status).toBe(200);
    const rv = await routes.revoke(new Request(`${BASE}/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t.json.refresh_token, client_id: clientId }).toString() }));
    expect(rv.status).toBe(200);
    expect((await me(t.json.access_token)).status).toBe(401);
    // unknown tokens are not an error
    expect((await routes.revoke(new Request(`${BASE}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ token: "nope" }).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } }))).status).toBe(200);
  });

  it("tolerates what real apps send: no redirect_uri with one registered, a long state, a reply message; 401 says where to sign in", async () => {
    const p = await pkce();
    const longState = "s".repeat(3000);
    const res = await authorize({ response_type: "code", client_id: clientId, code_challenge: p.challenge, code_challenge_method: "S256", state: longState });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    signedIn = OWNER;
    const f = new FormData();
    f.set("t", to.searchParams.get("t")!); f.set("decision", "approve"); f.set("access", "read");
    const back = await redirectOf(decide(f));
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe(longState);
    const r = await token({ grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: p.verifier });
    expect(r.status).toBe(200);
    expect((await authorize({ response_type: "code", client_id: clientId, code_challenge: p.challenge, code_challenge_method: "S256", state: "s".repeat(5000) })).headers.get("location")).toMatch(/error=invalid_request/);

    // no token at all: RFC 6750 §3.1 — no error code, just the metadata address
    const anon = await routes.mcp(new Request(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).not.toMatch(/error=/);
    expect(anon.headers.get("www-authenticate")).toMatch(/resource_metadata=/);
    // a JSON-RPC response sent to us is accepted and ignored
    const reply = await routes.mcp(new Request(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${r.json.access_token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 9, result: {} }) }));
    expect(reply.status).toBe(202);
  });

  it("won't refresh for a user who may no longer use assistants", async () => {
    const { back, verifier } = await signIn({ access: "read" });
    const t = await token({ grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: verifier, redirect_uri: CALLBACK });
    const { eq } = await import("drizzle-orm");
    await db.update(s.users).set({ isActive: false }).where(eq(s.users.authUserId, OWNER));
    try {
      const r = await token({ grant_type: "refresh_token", refresh_token: t.json.refresh_token });
      expect(r.json.error).toBe("invalid_grant");
      expect(r.json.error_description).toMatch(/can no longer/);
    } finally {
      await db.update(s.users).set({ isActive: true }).where(eq(s.users.authUserId, OWNER));
    }
    expect((await token({ grant_type: "refresh_token", refresh_token: t.json.refresh_token })).status).toBe(200); // back on: works again
  });

  it("the AI button lists the chat apps this user connected — one per app, none once revoked, nothing without ai.connect", async () => {
    const { myWebChats } = await import("../src/lib/services/ai-connections");
    signedIn = OWNER;
    const mine = await myWebChats({});
    expect(mine).toMatchObject({ ok: true, data: [{ key: "claude", label: "Claude", url: "https://claude.ai/new" }] });
    signedIn = CLERK; // role has no ai.connect
    expect((await myWebChats({})).ok).toBe(false);
    const { eq } = await import("drizzle-orm");
    await db.update(s.aiConnections).set({ revokedAt: new Date() }).where(eq(s.aiConnections.type, "oauth"));
    signedIn = OWNER;
    expect(await myWebChats({})).toMatchObject({ ok: true, data: [] });
  });
});
