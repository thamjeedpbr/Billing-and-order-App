import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { googleAuthUrl } from "../src/lib/services/youtube";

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
});
