"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { blockAiClient, disconnectAllForBusiness, superDisconnect, unblockAiClient } from "@/lib/services/ai-admin";

/** Super admin › AI assistants: Disconnect all (a business) and Block (an AI app) — each asks for a reason, which is logged. */
export function AiAdminAction({ kind, id, name }: { kind: "disconnect" | "disconnect-one" | "block" | "unblock"; id: number; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (kind === "unblock") {
    return <button type="button" className="text-[13px] font-medium text-accent hover:underline" onClick={async () => {
      const r = await unblockAiClient({ id });
      if (r.ok) { toast("Unblocked"); router.refresh(); } else toast(r.error.message, "error");
    }}>Unblock</button>;
  }
  const submit = async (fd: FormData) => {
    setBusy(true); setError(null);
    const reason = String(fd.get("reason") ?? "");
    if (kind === "disconnect-one") {
      const r = await superDisconnect({ id, reason });
      setBusy(false);
      if (!r.ok) { setError(r.error.fieldErrors?.reason?.[0] ?? r.error.message); return; }
      toast("Disconnected"); setOpen(false); router.refresh(); return;
    }
    const r = kind === "disconnect" ? await disconnectAllForBusiness({ businessId: id, reason }) : await blockAiClient({ id, reason });
    setBusy(false);
    if (!r.ok) { setError(r.error.fieldErrors?.reason?.[0] ?? r.error.message); return; }
    const n = "count" in r.data ? r.data.count : r.data.connections;
    toast(kind === "disconnect" ? `Disconnected ${n} assistant${n === 1 ? "" : "s"}` : `Blocked${n ? ` — ${n} connection${n === 1 ? "" : "s"} closed` : ""}`);
    setOpen(false); router.refresh();
  };
  return (
    <>
      <button type="button" className="text-[13px] font-medium text-stop hover:underline" onClick={() => setOpen(true)}>{kind === "disconnect" ? "Disconnect all" : kind === "disconnect-one" ? "Disconnect" : "Block"}</button>
      {open && (
        <Modal title={kind === "disconnect" ? `Disconnect every assistant of ${name}?` : kind === "disconnect-one" ? `Disconnect ${name}?` : `Block ${name}?`} onClose={() => setOpen(false)}>
          <form action={submit} className="flex flex-col gap-3 p-4 text-[13.5px]">
            <p className="text-ink-soft">{kind === "disconnect-one" ? "This assistant stops working at once. Its user can connect it again." : kind === "disconnect"
              ? "Every connected AI assistant and personal token in this business stops working at once. People can connect again afterwards."
              : "This app can't sign in to any business again, and every connection it holds is closed now. You can unblock it later."}</p>
            <Field label="Reason (goes in the log)" error={error ? [error] : undefined}><Input name="reason" required minLength={3} maxLength={200} autoFocus placeholder={kind === "disconnect" ? "e.g. owner reported a lost laptop" : "e.g. pretends to be Claude"} /></Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={busy} className="!bg-stop !border-stop">{kind === "disconnect" ? "Disconnect all" : kind === "disconnect-one" ? "Disconnect" : "Block app"}</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
