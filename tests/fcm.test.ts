import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { appAddress, firebaseAccess, firebaseApp, firebaseProblem, sendToApp, serviceAccount } from "../src/lib/fcm";

/** docs/41 §7 — messages to the Android app: the two files from Firebase, and what we do with Google's answers. */
const pem = () => generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const key = (email = "a@shop-app.iam.gserviceaccount.com") => serviceAccount(JSON.stringify({ type: "service_account", project_id: "shop-app", client_email: email, private_key: pem().privateKey }))!;
const m = { title: "New order", body: "Table 1", url: "/sales/orders/1", tag: "order-1" }, to = `fcm:${"a".repeat(140)}`;
const answers = (...list: Array<() => Response>) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal("fetch", async (u: string, init: RequestInit) => { calls.push({ url: u, init }); return u.includes("oauth2") ? Response.json({ access_token: `pass-${calls.length}`, expires_in: 3600 }) : (list.length > 1 ? list.shift()! : list[0]!)(); });
  return calls;
};
const refuse = (status: number, details: object[] = [], message = "no") => () => Response.json({ error: { message, details } }, { status });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Firebase", () => {
  it("knows its two files, and nothing else", () => {
    const k = pem(), file = { type: "service_account", project_id: "shop-app", client_email: "a@b.c", private_key: k.privateKey, other: 1 };
    expect(serviceAccount(JSON.stringify(file, null, 2).replace(/\n/g, ""))).toEqual({ projectId: "shop-app", clientEmail: "a@b.c", privateKey: k.privateKey }); // pasted into one line
    for (const bad of ["", "x", "[]", "{}", JSON.stringify({ ...file, type: "authorized_user" }), JSON.stringify({ ...file, private_key: "x" }), JSON.stringify({ ...file, project_id: "../x" })]) expect(serviceAccount(bad)).toBeNull();
    const g = (pkg: string) => JSON.stringify({ project_info: { project_id: "shop-app", project_number: "123" }, client: [{ client_info: { mobilesdk_app_id: "1:123:android:abc", android_client_info: { package_name: pkg } }, api_key: [{ current_key: "k".repeat(39) }] }] });
    const a = firebaseApp(g("com.quikpair.billing"));
    expect(a).toEqual({ projectId: "shop-app", senderId: "123", appId: "1:123:android:abc", apiKey: "k".repeat(39) }); expect(firebaseApp(JSON.stringify(a))).toEqual(a);
    for (const bad of ["", "{}", g("com.other.app"), JSON.stringify(file)]) expect(firebaseApp(bad)).toBeNull();
    expect(appAddress.test(to)).toBe(true); expect(appAddress.test("fcm:a b")).toBe(false); expect(appAddress.test("https://x")).toBe(false);
  });
  it("signs in with the key, once an hour", async () => {
    const calls = answers(() => Response.json({})), k = key("once@x.y"), now = Date.now();
    await firebaseAccess(k, now); await firebaseAccess(k, now + 50 * 60_000); expect(calls).toHaveLength(1);
    const [h, b, sig] = new URLSearchParams(String(calls[0]!.init.body)).get("assertion")!.split(".");
    expect(verify("sha256", Buffer.from(`${h}.${b}`), createPublicKey(k.privateKey), Buffer.from(sig!, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(b!, "base64url").toString())).toMatchObject({ iss: "once@x.y", aud: "https://oauth2.googleapis.com/token", scope: "https://www.googleapis.com/auth/firebase.messaging" });
    await firebaseAccess(k, now + 56 * 60_000); expect(calls).toHaveLength(2);
  });
  it("sent, gone, or not now", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const k = key(), send = () => sendToApp(k, to, m, 900, 1);
    let calls = answers(() => Response.json({})); expect(await send()).toBe("sent");
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ message: { token: "a".repeat(140), data: m, android: { priority: "HIGH", ttl: "900s" } } });
    answers(refuse(404, [{ errorCode: "UNREGISTERED" }])); expect(await send()).toBe("gone");
    answers(refuse(400, [{ fieldViolations: [{ field: "message.token" }] }])); expect(await send()).toBe("gone");
    answers(refuse(403)); expect(await send()).toBe("failed"); // the project's settings: no tablet is forgotten for it
    answers(refuse(503), () => Response.json({})); expect(await send()).toBe("sent");
    answers(refuse(503)); expect(await send()).toBe("failed");
    calls = answers(refuse(401), () => Response.json({})); expect(await send()).toBe("sent"); expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1); // a new pass
  });
  it("says what is wrong with the setup, and sends nothing to find out", async () => {
    const calls = answers(refuse(400, [{ fieldViolations: [{ field: "message.token" }] }])), k = key("check@x.y"); expect(await firebaseProblem(k)).toBeNull();
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toMatchObject({ validate_only: true });
    answers(refuse(403, [], "Firebase Cloud Messaging API has not been used")); expect(await firebaseProblem(k)).toContain("has not been used");
    vi.stubGlobal("fetch", async () => Response.json({ error: "invalid_grant" }, { status: 400 })); expect(await firebaseProblem(key("new@x.y"))).toMatch(/refused the Firebase key \(400 invalid_grant\)/);
  });
});
