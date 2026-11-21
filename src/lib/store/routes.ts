import "server-only";
import type { Handler } from "./api";
import { getBanners, getCategories, getPage, getProduct, getProducts, getStore } from "./catalog";
import { addAddress, deleteAddress, getMe, listAddresses, requestOtp, signOut, updateAddress, updateMe, verifyOtp } from "./customers";

/**
 * docs/27 §5 — the Store API's routes (E2: the catalogue; E3: customer sign-in, profile, addresses). `{id}` segments are passed to the handler in order. The
 * OpenAPI file (lib/store/openapi.ts) lists exactly these; tests/store-api.test.ts checks the two agree.
 */
export type Route = { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; run: (params: string[]) => Handler };

export const ROUTES: Route[] = [
  { method: "GET", path: "/store", run: () => (ctx) => getStore(ctx) },
  { method: "GET", path: "/pages/{slug}", run: ([slug]) => (ctx) => getPage(ctx, slug!) },
  { method: "GET", path: "/banners", run: () => (ctx) => getBanners(ctx) },
  { method: "GET", path: "/categories", run: () => (ctx) => getCategories(ctx) },
  { method: "GET", path: "/products", run: () => (ctx) => getProducts(ctx) },
  { method: "GET", path: "/products/{id}", run: ([id]) => (ctx) => getProduct(ctx, id!) },
  { method: "POST", path: "/auth/otp", run: () => requestOtp },
  { method: "POST", path: "/auth/verify", run: () => verifyOtp },
  { method: "POST", path: "/auth/logout", run: () => signOut },
  { method: "GET", path: "/me", run: () => getMe },
  { method: "PATCH", path: "/me", run: () => updateMe },
  { method: "GET", path: "/me/addresses", run: () => listAddresses },
  { method: "POST", path: "/me/addresses", run: () => addAddress },
  { method: "PATCH", path: "/me/addresses/{id}", run: ([id]) => (ctx, req) => updateAddress(ctx, req, id!) },
  { method: "DELETE", path: "/me/addresses/{id}", run: ([id]) => (ctx, req) => deleteAddress(ctx, req, id!) },
];

/** The route for a method and the path segments after /api/store/v1, with its `{…}` values; null = no such route. */
export function matchRoute(method: string, segments: string[]): { route: Route; params: string[] } | null {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const parts = route.path.split("/").filter(Boolean);
    if (parts.length !== segments.length) continue;
    const params: string[] = [];
    if (parts.every((p, i) => (p.startsWith("{") ? (params.push(segments[i]!), true) : p === segments[i]))) return { route, params };
  }
  return null;
}
