/**
 * Super admin "Log in as" from the browser: starts it through /admin/impersonate/start (see there why not a server
 * action), then a full load of "/" so every screen and cookie goes by the user being looked at.
 * Returns an error message to show, or never returns (the page is leaving).
 */
export async function startLoginAs(target: { businessId: number; userId?: number }): Promise<string | null> {
  try {
    const res = await fetch("/admin/impersonate/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(target) });
    const r = (await res.json().catch(() => null)) as { ok: boolean; error?: { message: string } } | null;
    if (!r?.ok) return r?.error?.message ?? "Something went wrong";
  } catch {
    return "Couldn't reach the server — check the connection and try again";
  }
  window.location.replace("/");
  return null;
}
