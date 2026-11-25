import { publicBase } from "@/lib/store/api";
import { storeOpenApi } from "@/lib/store/openapi";

/** docs/27 §5a — the Store API's contract, public, so the shop-front repo can generate its types from it. */
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return new Response(JSON.stringify(storeOpenApi(publicBase(req)), null, 2), { headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*",
  } });
}
