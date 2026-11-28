import "../src/lib/env/load";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";

/**
 * docs/31 W1 — a number connected by Super admin through Quikpair, end to end: the webhook registered, signed events
 * routed to the business, chats matched to the customer by number, a photo copied into the business's store, replies
 * inside the 24-hour window with their delivery ticks, staff writing from the phone app, who sees which chat, and
 * disconnecting. Quikpair and the file store (S3) are in-memory fakes behind `fetch`.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: 1 }, business: null }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

const SECRET = "whsec_test_secret";
const objects = new Map<string, Uint8Array>();
const qpCalls: Array<{ method: string; path: string; body: unknown }> = [];
let qpSent = 0;

async function fake(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  const u = new URL(req.url);
  const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
  if (u.host === "backend.quikpair.com") {
    const path = u.pathname.replace("/api/v1/whatsapp/", "");
    const body = req.method === "POST" && req.headers.get("content-type")?.includes("json") ? await req.json() : undefined;
    qpCalls.push({ method: req.method, path, body });
    if (req.headers.get("authorization") !== "Bearer qp_wa_live_key") return json({ error: { code: "invalid_api_key" } }, 401);
    if (path === "account") return json({ phone_number_id: "1098765432", waba_id: "2223334445", display_phone_number: "+91 94460 00000", verified_name: "Rahman Supermarket", quality_rating: "GREEN" });
    if (path === "webhook-endpoints" && req.method === "GET") return json({ data: [] });
    if (path === "webhook-endpoints" && req.method === "POST") return json({ id: "we_1", secret: SECRET }, 201);
    if (path.startsWith("webhook-endpoints/") && req.method === "DELETE") return new Response(null, { status: 204 });
    if (path === "messages") return json({ id: `msg_out_${++qpSent}`, status: "queued", billing: "free" }, 202);
    if (path.endsWith("/read")) return json({ ok: true });
    if (path === "media/777") return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
    return json({ error: { code: "not_found" } }, 404);
  }
  // S3 (the file store): objects by host + path
  const k = `${u.host}${decodeURIComponent(u.pathname)}`;
  if (req.method === "PUT") { objects.set(k, new Uint8Array(await req.arrayBuffer())); return new Response(null, { status: 200 }); }
  if (req.method === "DELETE") { objects.delete(k); return new Response(null, { status: 204 }); }
  const got = objects.get(k);
  if (!got) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  return new Response(req.method === "HEAD" ? null : (got as BodyInit), { status: 200 });
}

let cleanup: (() => Promise<void>) | null = null;
afterAll(async () => { vi.unstubAllGlobals(); await cleanup?.(); });

run("WhatsApp through Quikpair (W1)", () => {
  it("connects, receives, matches, stores files, replies with ticks, and disconnects", async () => {
    const name = `bo_wa_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    process.env.APP_URL = "https://app.example.com";
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    cleanup = async () => { await sql.end({ timeout: 5 }); await admin.unsafe(`drop database if exists ${name} with (force)`); await admin.end({ timeout: 5 }); };
    vi.stubGlobal("fetch", fake);

    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    const { getControlDb } = await import("../src/lib/db/client");
    const s = await import("../src/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getControlDb();
    const wa = await import("../src/lib/services/whatsapp-admin");
    const inbox = await import("../src/lib/services/whatsapp-inbox");
    const { hmacHex } = await import("../src/lib/whatsapp/shape");
    const hook = await import("../src/app/api/whatsapp/hook/[id]/route");
    const { seal } = await import("../src/lib/db/secret-box");

    // the platform's file store: an S3 (R2) store, set straight in (Super admin › Storage's own check is tested elsewhere)
    await db.insert(s.storageConfigs).values({ businessId: 0, provider: "s3", preset: "r2", endpoint: "https://files.r2.example.com", region: "auto", bucket: "bo-files", accessKeyId: "AK", secretSealed: await seal("SK"), pathStyle: true });
    const [b] = await db.insert(s.businesses).values({ name: "Rahman Supermarket", timeZone: "Asia/Kolkata" }).returning();
    const bid = b!.id;
    const [asha] = await db.insert(s.contacts).values({ businessId: bid, kind: "customer", displayName: "Asha", mobile: "+919446088633" } as never).returning();
    const mkUser = async (first: string) => (await db.insert(s.users).values({ businessId: bid, authUserId: crypto.randomUUID(), username: first.toLowerCase(), firstName: first } as never).returning())[0]!;
    const meena = await mkUser("Meena"), ravi = await mkUser("Ravi");

    // ── Super admin connects the number: wrong key refused, then the right one; the webhook is registered
    const bad = await wa.adminConnectWhatsapp({ businessId: bid, provider: "quikpair", apiKey: "qp_wa_wrong" });
    expect(bad.ok).toBe(false);
    const notQp = await wa.adminConnectWhatsapp({ businessId: bid, provider: "quikpair", apiKey: "sk_live_123" });
    expect(!notQp.ok && notQp.error).toBeTruthy();
    const con = await wa.adminConnectWhatsapp({ businessId: bid, provider: "quikpair", apiKey: "qp_wa_live_key", label: "Shop" });
    expect(con.ok && con.data).toMatchObject({ number: "+91 94460 00000", name: "Rahman Supermarket" });
    const [ch] = await db.select().from(s.waChannels).where(eq(s.waChannels.businessId, bid));
    expect(ch).toMatchObject({ provider: "quikpair", status: "connected", webhookEndpointId: "we_1", phoneNumberId: "1098765432" });
    expect(ch!.credentialsSealed).not.toContain("qp_wa_live_key");
    const reg = qpCalls.find((c) => c.method === "POST" && c.path === "webhook-endpoints")!;
    expect(reg.body).toMatchObject({ url: `https://app.example.com/api/whatsapp/hook/${ch!.publicId}` });
    const [bz] = await db.select({ m: s.businesses.enabledModules }).from(s.businesses).where(eq(s.businesses.id, bid));
    expect((bz!.m as Record<string, boolean>).whatsapp).toBe(true);
    const view = await wa.adminWhatsappView(bid);
    expect(view).toMatchObject({ moduleOn: true, channel: { number: "+91 94460 00000", status: "connected", webhookRegistered: true } });
    expect(JSON.stringify(view)).not.toContain("qp_wa_live_key");

    // ── signed events come in
    const post = async (event: unknown, o: { secret?: string; id?: string } = {}) => {
      const raw = JSON.stringify(event);
      const t = Math.floor(Date.now() / 1000);
      const req = new Request(`https://app.example.com/api/whatsapp/hook/${o.id ?? ch!.publicId}`, {
        method: "POST", body: raw, headers: { "content-type": "application/json", "x-quikpair-signature": `t=${t},v1=${await hmacHex(o.secret ?? SECRET, `${t}.${raw}`)}` },
      });
      return (await hook.POST(req, { params: Promise.resolve({ id: o.id ?? ch!.publicId }) })).status;
    };
    const textIn = { id: "evt_1", event: "message.received", data: { message: { id: "msg_in_1", wamid: "wamid.IN1", from: "919446088633", name: "Asha K", type: "text", text: { body: "2 kg onion, 6 eggs" }, timestamp: new Date().toISOString() } } };
    expect(await post(textIn)).toBe(200);
    expect(await post(textIn)).toBe(200); // a repeat delivery
    expect(await post(textIn, { secret: "whsec_wrong" })).toBe(403);
    expect(await post(textIn, { id: "nosuchchannel0000000" })).toBe(404);

    const convs = await db.select().from(s.waConversations).where(eq(s.waConversations.businessId, bid));
    expect(convs).toHaveLength(1);
    const conv = convs[0]!;
    expect(conv).toMatchObject({ waId: "919446088633", name: "Asha K", contactId: asha!.id, unread: 1, needsReply: true, status: "open", lastPreview: "2 kg onion, 6 eggs" });
    expect(await db.select().from(s.waMessages).where(eq(s.waMessages.conversationId, conv.id))).toHaveLength(1);

    // ── a photo: kept in the business's own store by the media job
    expect(await post({ id: "evt_2", event: "message.received", data: { message: { id: "msg_in_2", wamid: "wamid.IN2", from: "919446088633", type: "image", image: { id: "777", mime_type: "image/jpeg", caption: "the list" } } } })).toBe(200);
    const [photo] = await db.select().from(s.waMessages).where(eq(s.waMessages.wamid, "wamid.IN2"));
    expect(photo).toMatchObject({ type: "image", mediaRef: "777", mediaKey: null });
    const [job] = await db.select().from(s.jobs).where(eq(s.jobs.kind, "whatsapp_media"));
    expect(job!.payload).toMatchObject({ messageId: photo!.id, channelId: ch!.id });
    await inbox.waMediaJob(job!);
    const [kept] = await db.select().from(s.waMessages).where(eq(s.waMessages.id, photo!.id));
    expect(kept!.mediaKey).toBe(`${bid}/whatsapp/${conv.id}/${photo!.id}.jpg`);
    expect([...objects.keys()].some((k) => k.endsWith(kept!.mediaKey!))).toBe(true);

    // ── staff: who sees the chat, opening it marks it read, a reply goes out and its ticks come back
    const session = (userId: number, perms: string[]) => ({
      user: { id: userId }, business: { id: bid, enabledModules: { whatsapp: true } }, permissions: new Set(perms), denied: new Set<string>(), locationIds: [],
    }) as unknown as import("../src/lib/auth/session").Session;
    const meenaS = session(meena.id, ["whatsapp.inbox.view", "whatsapp.reply"]);
    const raviS = session(ravi.id, ["whatsapp.inbox.view", "whatsapp.reply", "whatsapp.assign", "whatsapp.inbox.view_all"]);
    expect((await inbox.listChats(meenaS, { filter: "unread" })).rows.map((r) => r.id)).toEqual([conv.id]);
    expect((await inbox.listChats(meenaS, { q: "asha" })).rows[0]).toMatchObject({ contactName: "Asha", windowOpen: true });
    expect((await inbox.listChats(meenaS, { q: "88633" })).rows).toHaveLength(1);
    const opened = await inbox.readChat(meenaS, conv.id);
    expect(opened.messages.map((m) => m.type)).toEqual(["text", "image"]);
    expect(qpCalls.some((c) => c.path === "messages/wamid.IN2/read")).toBe(true);

    const sent = await inbox.sendToChat(meenaS, conv.id, { type: "text", text: "Total ₹184. Ready in 20 minutes" });
    expect(sent).toMatchObject({ direction: "out", source: "staff", status: "sent", providerId: "msg_out_1", sentByUserId: meena.id });
    expect(qpCalls.find((c) => c.path === "messages")!.body).toMatchObject({ to: "919446088633", type: "text", text: { body: "Total ₹184. Ready in 20 minutes" } });
    const status = (st: string) => post({ id: `evt_${st}`, event: "message.status", data: { message: { id: "msg_out_1", wamid: "wamid.OUT1", status: st } } });
    await status("read");
    await status("delivered"); // late: doesn't undo read
    const [ticked] = await db.select().from(s.waMessages).where(eq(s.waMessages.id, sent.id));
    expect(ticked).toMatchObject({ status: "read", wamid: "wamid.OUT1" });
    const [after] = await db.select().from(s.waConversations).where(eq(s.waConversations.id, conv.id));
    expect(after).toMatchObject({ unread: 0, needsReply: false });

    // ── a chat Ravi takes is no longer Meena's to see
    await expect(inbox.assignChat(meenaS, conv.id, ravi.id)).rejects.toThrow(/only take a chat yourself/);
    await inbox.assignChat(raviS, conv.id, ravi.id);
    expect((await inbox.listChats(meenaS)).rows).toHaveLength(0);
    await expect(inbox.readChat(meenaS, conv.id)).rejects.toThrow(/isn't yours/);
    expect((await inbox.listChats(raviS, { filter: "mine" })).rows).toHaveLength(1);

    // ── staff answered from the WhatsApp Business app on the phone
    await post({ id: "evt_echo", event: "message.echo", data: { message: { id: "msg_echo", wamid: "wamid.E1", to: "919446088633", type: "text", text: { body: "Sent with the boy" } } } });
    const [echo] = await db.select().from(s.waMessages).where(eq(s.waMessages.wamid, "wamid.E1"));
    expect(echo).toMatchObject({ direction: "out", source: "business_app", body: "Sent with the boy" });

    // ── after 24 hours only a template may go
    await db.update(s.waConversations).set({ lastInboundAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(s.waConversations.id, conv.id));
    await expect(inbox.sendToChat(raviS, conv.id, { type: "text", text: "Hello?" })).rejects.toThrow(/24 hours/);
    await expect(inbox.sendToChat(raviS, conv.id, { type: "template", name: "bill_ready", language: "en" })).rejects.toThrow(/can't send templates/);

    // ── a stranger writes: a new chat with no customer yet
    await post({ id: "evt_new", event: "message.received", data: { message: { id: "msg_in_9", from: "971501234567", name: "New", type: "audio", audio: { id: "888", mime_type: "audio/ogg" } } } });
    const stranger = (await inbox.listChats(raviS, { q: "971501234567" })).rows[0]!;
    expect(stranger).toMatchObject({ contactId: null, lastPreview: "🎤 Voice message" });
    expect(await inbox.unreadChats(raviS)).toBe(1);
    expect(await inbox.inboxCounts(raviS)).toMatchObject({ all: 2, unread: 1, mine: 1, unassigned: 1 });
    expect((await inbox.readChat(raviS, conv.id)).senders).toEqual({ [meena.id]: "Meena" });

    // ── the panel beside a chat: the customer, their balance and bills; who may take it
    const panel = await inbox.chatSide(raviS, conv.id);
    expect(panel.contact).toMatchObject({ id: asha!.id, name: "Asha", kind: "customer" });
    expect(Number(panel.contact!.balance)).toBe(0);
    expect(panel.staff?.map((u) => u.name).sort()).toEqual(["Meena", "Ravi"]);
    expect(panel.number).toMatchObject({ display: "+91 94460 00000", provider: "quikpair" });
    expect((await inbox.chatSide(raviS, stranger.id)).contact).toBeNull();
    // "Add as customer" ties the chat to the new (or an existing) customer
    await inbox.linkChatContact(raviS, stranger.id, asha!.id);
    expect((await inbox.chatSide(raviS, stranger.id)).contact?.id).toBe(asha!.id);
    await expect(inbox.linkChatContact(raviS, stranger.id, 999999)).rejects.toThrow(/customer of this business/);
    await inbox.linkChatContact(raviS, stranger.id, null);

    // ── a photo sent from the compose box: kept in the store, sent by a signed link; other files refused
    await expect(inbox.sendFileToChat(raviS, stranger.id, new File(["hi"], "note.txt", { type: "text/plain" }))).rejects.toThrow(/photo .* or a PDF/);
    const pic = await inbox.sendFileToChat(raviS, stranger.id, new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "price list.png", { type: "image/png" }), "Today's prices");
    expect(pic).toMatchObject({ type: "image", status: "sent", mediaMime: "image/png", mediaName: "price list.png", body: "Today's prices" });
    expect(pic.mediaKey).toMatch(new RegExp(`^${bid}/whatsapp/${stranger.id}/out-\\d+-price_list\\.png$`));
    expect([...objects.keys()].some((k) => k.endsWith(pic.mediaKey!))).toBe(true);
    const picCall = qpCalls.filter((c) => c.path === "messages").at(-1)!.body as { type: string; image: { link: string; caption: string } };
    expect(picCall).toMatchObject({ type: "image", image: { caption: "Today's prices" } });
    expect(picCall.image.link).toMatch(/^https:\/\/files\.r2\.example\.com\//);
    await expect(inbox.sendFileToChat(raviS, conv.id, new File(["%PDF"], "bill.pdf", { type: "application/pdf" }))).rejects.toThrow(/24 hours/);

    // ── done, then disconnect: the webhook is removed in Quikpair, events are refused, the chats stay
    await inbox.setChatDone(raviS, stranger.id, true);
    expect((await inbox.listChats(raviS, { filter: "done" })).rows.map((r) => r.id)).toEqual([stranger.id]);
    const off = await wa.adminDisconnectWhatsapp({ businessId: bid });
    expect(off.ok).toBe(true);
    expect(qpCalls.some((c) => c.method === "DELETE" && c.path === "webhook-endpoints/we_1")).toBe(true);
    expect(await post(textIn)).toBe(404);
    expect(await db.select().from(s.waConversations).where(eq(s.waConversations.businessId, bid))).toHaveLength(2);
  }, 60_000);
});
