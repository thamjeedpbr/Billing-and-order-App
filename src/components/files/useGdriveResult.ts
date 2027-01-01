"use client";
import { useEffect } from "react";
import { toast } from "@/components/ui/toast";

/** Back from Google (`?gdrive=…`, docs/31 §A4): say how it went, once, and take it out of the address. */
export function useGdriveResult() {
  useEffect(() => {
    const u = new URL(window.location.href);
    const msg = u.searchParams.get("gdrive");
    if (!msg) return;
    u.searchParams.delete("gdrive");
    window.history.replaceState(null, "", u);
    toast(msg, msg.startsWith("Google Drive connected") ? undefined : "error");
  }, []);
}
