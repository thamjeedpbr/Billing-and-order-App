/**
 * The app's public address for redirects and Google's return address. Behind nginx `req.url` is the Node server's own
 * address (https://localhost:3101), so a redirect made from it sends the person to their own computer.
 */
export function appOrigin(req: { nextUrl: { origin: string } }): string {
  return (process.env.APP_URL ?? "").trim().replace(/\/+$/, "") || req.nextUrl.origin;
}
