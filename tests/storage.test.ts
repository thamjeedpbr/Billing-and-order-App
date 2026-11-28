import { afterEach, describe, expect, it, vi } from "vitest";
import { checkEndpoint, ownerOfKey, sameConfig } from "@/lib/files/config";
import { bucketBase, makeStore, type S3Config } from "@/lib/files/drivers";

describe("file storage (docs/12 §6b)", () => {
  it("a file's owner comes from its key", () => {
    expect(ownerOfKey("12/attachments/repair/5/a.pdf")).toBe(12);
    expect(ownerOfKey("log-trim/0/2026-10.csv.gz")).toBe(0);
    expect(ownerOfKey("12x/a")).toBe(0);
  });

  it("a business's store must be a public https address", () => {
    expect(checkEndpoint("https://abc.r2.cloudflarestorage.com", false)).toBeNull();
    expect(checkEndpoint("https://ref.supabase.co/storage/v1/s3", false)).toBeNull();
    for (const bad of ["http://s3.example.com", "https://localhost:9000", "https://127.0.0.1", "https://10.0.0.5", "https://192.168.1.9",
      "https://169.254.169.254", "https://172.20.0.1", "https://[::1]", "https://minio.internal", "https://user:pw@s3.example.com", "not a url", "https://s3.example.com?x=1"]) {
      expect(checkEndpoint(bad, false), bad).not.toBeNull();
    }
  });

  it("the super admin may use a private or plain-http address (own MinIO)", () => {
    expect(checkEndpoint("http://10.0.0.5:9000", true)).toBeNull();
    expect(checkEndpoint("ftp://10.0.0.5", true)).not.toBeNull();
  });

  const c: S3Config = { endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto", bucket: "files", accessKeyId: "AKID", secret: "SECRET", pathStyle: true };

  it("path-style and virtual-hosted addresses", () => {
    expect(bucketBase(c)).toBe("https://acct.r2.cloudflarestorage.com/files");
    expect(bucketBase({ ...c, endpoint: "https://s3.ap-south-1.amazonaws.com", pathStyle: false })).toBe("https://files.s3.ap-south-1.amazonaws.com");
    expect(bucketBase({ ...c, endpoint: "https://ref.supabase.co/storage/v1/s3/" })).toBe("https://ref.supabase.co/storage/v1/s3/files");
  });

  it("a change of secret alone is the same store; another bucket is not", () => {
    expect(sameConfig({ kind: "s3", ...c }, { kind: "s3", ...c, secret: "other" })).toBe(true);
    expect(sameConfig({ kind: "s3", ...c }, { kind: "s3", ...c, bucket: "b2" })).toBe(false);
    expect(sameConfig({ kind: "supabase" }, { kind: "s3", ...c })).toBe(false);
    expect(sameConfig({ kind: "supabase" }, { kind: "supabase" })).toBe(true);
  });

  describe("S3 driver", () => {
    afterEach(() => vi.unstubAllGlobals());
    const fake = () => {
      const files = new Map<string, { body: Uint8Array; type: string }>();
      const calls: Array<{ method: string; url: string; auth: string | null }> = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const u = new URL(req.url);
        calls.push({ method: req.method, url: req.url, auth: req.headers.get("authorization") });
        const key = decodeURIComponent(u.pathname.replace(/^\/files\//, ""));
        if (req.method === "PUT") { files.set(key, { body: new Uint8Array(await req.arrayBuffer()), type: req.headers.get("content-type") ?? "" }); return new Response(null, { status: 200 }); }
        if (req.method === "GET" && u.searchParams.get("list-type") === "2") {
          const prefix = u.searchParams.get("prefix") ?? "", after = u.searchParams.get("start-after");
          const keys = [...files.keys()].filter((k) => k.startsWith(prefix) && (!after || k > after)).sort();
          return new Response(`<?xml version="1.0"?><ListBucketResult>${keys.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key></Contents>`).join("")}</ListBucketResult>`, { status: 200 });
        }
        const f = files.get(key);
        if (req.method === "HEAD") return new Response(null, { status: f ? 200 : 404 });
        if (req.method === "GET") return f ? new Response(f.body as BodyInit, { status: 200, headers: { "content-type": f.type } }) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
        if (req.method === "DELETE") { files.delete(key); return new Response(null, { status: 204 }); }
        return new Response(null, { status: 400 });
      });
      return { files, calls };
    };

    it("puts, reads, lists and deletes under <bucket>/<key>, signed", async () => {
      const { files, calls } = fake();
      const st = makeStore({ kind: "s3", ...c });
      await st.put("attachments", "7/repair/1/a b&c.pdf", new TextEncoder().encode("hello"), "application/pdf");
      expect([...files.keys()]).toEqual(["attachments/7/repair/1/a b&c.pdf"]);
      expect(calls[0]!.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/auto\/s3\/aws4_request/);
      expect(await st.has("attachments", "7/repair/1/a b&c.pdf")).toBe(true);
      expect(await st.has("products", "7/repair/1/a b&c.pdf")).toBe(false);
      const got = await st.get("attachments", "7/repair/1/a b&c.pdf");
      expect(new TextDecoder().decode(got!.body)).toBe("hello");
      expect(got!.contentType).toBe("application/pdf");
      expect(await st.get("attachments", "7/none")).toBeNull();
      await st.put("attachments", "8/x.png", new Uint8Array([1]), "image/png");
      expect(await st.list("attachments", "7/", null, 100)).toEqual(["7/repair/1/a b&c.pdf"]);
      expect(await st.list("attachments", "", "7/repair/1/a b&c.pdf", 100)).toEqual(["8/x.png"]);
      await st.del("attachments", "7/repair/1/a b&c.pdf");
      expect(files.has("attachments/7/repair/1/a b&c.pdf")).toBe(false);
    });

    it("a signed link carries its expiry and no secret", async () => {
      const st = makeStore({ kind: "s3", ...c });
      const url = new URL((await st.sign("products", "7/store/p/1.webp", 600))!);
      expect(url.origin + url.pathname).toBe("https://acct.r2.cloudflarestorage.com/files/products/7/store/p/1.webp");
      expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
      expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
      expect(url.toString()).not.toContain("SECRET");
    });

    it("an error says what the store answered", async () => {
      vi.stubGlobal("fetch", async () => new Response("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", { status: 403 }));
      await expect(makeStore({ kind: "s3", ...c }).put("exports", "0/a", new Uint8Array([1]), "text/plain")).rejects.toThrow("upload failed: 403 AccessDenied — Access Denied");
    });
  });
});

describe("daily backups at the business's own time (docs/12 §6c, docs/31 §A2)", async () => {
  const { zonedInstant, lastScheduled, monthlyIds, KEEP_CHOICES, DEFAULT_KEEP_DAYS, KEEP_MONTHLY_CHOICES, RUN_AT_RE } = await import("@/lib/services/backups");
  it("a local time becomes the right instant in any time zone", () => {
    expect(zonedInstant("2026-11-26", "02:00", "Asia/Kolkata").toISOString()).toBe("2026-11-25T20:30:00.000Z");
    expect(zonedInstant("2026-11-26", "02:00", "Asia/Dubai").toISOString()).toBe("2026-11-25T22:00:00.000Z");
    expect(zonedInstant("2026-07-01", "23:30", "Europe/London").toISOString()).toBe("2026-07-01T22:30:00.000Z"); // summer time
    expect(zonedInstant("2026-12-01", "23:30", "Europe/London").toISOString()).toBe("2026-12-01T23:30:00.000Z");
  });
  it("the time that last came: today's once it has passed, else yesterday's", () => {
    expect(lastScheduled(new Date("2026-11-25T21:00:00Z"), "02:00", "Asia/Kolkata").toISOString()).toBe("2026-11-25T20:30:00.000Z");
    expect(lastScheduled(new Date("2026-11-25T20:00:00Z"), "02:00", "Asia/Kolkata").toISOString()).toBe("2026-11-24T20:30:00.000Z");
    expect(lastScheduled(new Date("2026-01-01T00:10:00Z"), "05:00", "Asia/Kolkata").toISOString()).toBe("2025-12-31T23:30:00.000Z");
  });
  it("the first good copy of each month, per destination, in the business's time zone", () => {
    const at = (iso: string) => new Date(iso);
    const ids = monthlyIds([
      { id: 1, target: "primary", status: "ok", startedAt: at("2026-10-31T20:30:00Z") }, // 1 Nov in India
      { id: 2, target: "primary", status: "ok", startedAt: at("2026-11-01T20:30:00Z") },
      { id: 3, target: "primary", status: "failed", startedAt: at("2026-10-01T20:30:00Z") },
      { id: 4, target: "primary", status: "ok", startedAt: at("2026-10-02T20:30:00Z") },
      { id: 5, target: "secondary", status: "ok", startedAt: at("2026-11-01T20:31:00Z") },
    ], "Asia/Kolkata");
    expect([...ids].sort()).toEqual([1, 4, 5]);
  });
  it("defaults are among the choices; times are HH:MM", () => {
    expect(KEEP_CHOICES).toContain(DEFAULT_KEEP_DAYS);
    expect(KEEP_MONTHLY_CHOICES).toContain(0);
    expect(RUN_AT_RE.test("02:00")).toBe(true);
    for (const bad of ["2:00", "24:00", "02:60", "02:00:00"]) expect(RUN_AT_RE.test(bad), bad).toBe(false);
  });
});
