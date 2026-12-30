import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { googleAuthUrl, revokeToken } from "../src/lib/services/youtube";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), getSession: async () => null }));

/** Behind nginx the request's own address is the Node server's: people must still be sent to the public one. */
describe("Google connect routes behind nginx", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ["video/google/start", () => import("../src/app/api/video/google/start/route")],
    ["video/google/callback", () => import("../src/app/api/video/google/callback/route")],
    ["backups/google/start", () => import("../src/app/api/backups/google/start/route")],
    ["backups/google/callback", () => import("../src/app/api/backups/google/callback/route")],
  ] as const)("%s redirects to APP_URL", async (p, load) => {
    vi.stubEnv("APP_URL", "https://erp.example.com/");
    const { GET } = await load();
    const res = await GET(new NextRequest(`https://localhost:3101/api/${p}`));
    expect(res.headers.get("location")).toBe("https://erp.example.com/login");
  });
  it("asks for the permission that deleting a video needs", () => {
    const scope = new URL(googleAuthUrl({ clientId: "x" }, "https://erp.example.com/cb", "s")).searchParams.get("scope")!.split(" ");
    expect(scope).toEqual(["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube"]);
  });
  it("gives the access back to Google on disconnect, and says when Google did not confirm", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    f.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    expect(await revokeToken("tok")).toBe(true);
    expect(String(f.mock.calls[0]![0])).toBe("https://oauth2.googleapis.com/revoke");
    expect(String(f.mock.calls[0]![1]!.body)).toBe("token=tok");
    f.mockResolvedValueOnce(new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 }));
    expect(await revokeToken("gone")).toBe(true);
    f.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    expect(await revokeToken("tok")).toBe(false);
    f.mockRejectedValueOnce(new Error("offline"));
    expect(await revokeToken("tok")).toBe(false);
    f.mockRestore();
  });
});
