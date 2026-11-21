import { json, preflight, runStoreApi, StoreApiError } from "@/lib/store/api";
import { matchRoute, ROUTES } from "@/lib/store/routes";

/** docs/27 — the Store API (`/api/store/v1/*`) for shop fronts on their own domains. Website only. */
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

async function handle(req: Request, { params }: Ctx) {
  const { path } = await params;
  const hit = matchRoute(req.method, path.map(decodeURIComponent));
  if (!hit) {
    const segs = path.map(decodeURIComponent);
    const known = [...new Set(ROUTES.map((r) => r.method))].some((m) => matchRoute(m, segs));
    const e = known ? new StoreApiError(405, "METHOD_NOT_ALLOWED", `${req.method} is not allowed here.`) : new StoreApiError(404, "NOT_FOUND", "No such endpoint. See /api/store/v1/openapi.json.");
    return json({ error: { code: e.code, message: e.message } }, e.status, req.headers.get("origin"));
  }
  return runStoreApi(req, hit.route.run(hit.params));
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = (req: Request) => preflight(req);
