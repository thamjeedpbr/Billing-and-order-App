import "server-only";
import type { Handler } from "./api";
import { getBanners, getCategories, getPage, getProduct, getProducts, getStore } from "./catalog";
import { addAddress, deleteAddress, getMe, listAddresses, requestOtp, signOut, updateAddress, updateMe, verifyOtp } from "./customers";
import { getAccount, getBill, getStatement, listBills, listPayments } from "./account";
import { cancelOrder, getOrder, listOrders, payInPerson, payOrder, placeOrder, quoteCart } from "./orders";
import { payAccount, payBill, verifyPayment } from "./pay";

/**
 * docs/27 §5 — the Store API's routes (E2: the catalogue; E3: customer sign-in, profile, addresses; E4: cart and orders; §7c: the account; §7d: paying online). `{id}` segments are passed to the handler in order. The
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
  { method: "GET", path: "/me/account", run: () => getAccount },
  { method: "GET", path: "/me/bills", run: () => listBills },
  { method: "GET", path: "/me/bills/{id}", run: ([id]) => (ctx, req) => getBill(ctx, req, id!) },
  { method: "GET", path: "/me/payments", run: () => listPayments },
  { method: "GET", path: "/me/statement", run: () => getStatement },
  { method: "POST", path: "/me/bills/{id}/pay", run: ([id]) => (ctx, req) => payBill(ctx, req, id!) },
  { method: "POST", path: "/me/account/pay", run: () => payAccount },
  { method: "POST", path: "/cart/quote", run: () => quoteCart },
  { method: "POST", path: "/orders", run: () => placeOrder },
  { method: "GET", path: "/orders", run: () => listOrders },
  { method: "GET", path: "/orders/{id}", run: ([id]) => (ctx, req) => getOrder(ctx, req, id!) },
  { method: "POST", path: "/orders/{id}/cancel", run: ([id]) => (ctx, req) => cancelOrder(ctx, req, id!) },
  { method: "POST", path: "/orders/{id}/pay", run: ([id]) => (ctx, req) => payOrder(ctx, req, id!) },
  { method: "POST", path: "/orders/{id}/pay-in-person", run: ([id]) => (ctx, req) => payInPerson(ctx, req, id!) },
  { method: "POST", path: "/pay/verify", run: () => verifyPayment },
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
