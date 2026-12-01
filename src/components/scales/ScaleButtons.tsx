"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, LinkButton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { cancelScaleJobAction, deleteScaleDeviceAction, retryScaleJobAction, sendAllScalesAction, sendScaleAction, testScaleAction } from "@/app/(app)/scales/actions";

/** docs/35 — Send changes / Send all / Test / file download for one scale. */
export function ScaleActions({ id, connection, changed, canSend, canManage }: { id: number; connection: "file" | "folder" | "tcp"; changed: number; canSend: boolean; canManage: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const run = (what: "changes" | "all" | "test") => start(async () => {
    const r = what === "test" ? await testScaleAction({ id }) : await sendScaleAction({ scaleId: id, mode: what });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    const n = "count" in r.data ? r.data.count : 0;
    toast(what === "test" ? "Connection test sent to the shop PC — the result shows here in a few seconds" : `${n} item${n === 1 ? "" : "s"} queued — the shop PC sends them now`);
    router.refresh();
    // the shop PC answers within seconds: show its result without a manual reload
    setTimeout(() => router.refresh(), 4000); setTimeout(() => router.refresh(), 12000);
  });
  return (
    <div className="flex flex-wrap gap-1.5">
      {canSend && connection !== "file" && <>
        <Button type="button" onClick={() => run("changes")} disabled={busy} title="Only items new or changed since the last send">{busy ? "Working…" : changed ? `Send ${changed} change${changed === 1 ? "" : "s"}` : "Send changes"}</Button>
        <Button type="button" variant="secondary" onClick={() => run("all")} disabled={busy} title="Every item again, e.g. after the scale was reset">Send all</Button>
        <Button type="button" variant="secondary" onClick={() => run("test")} disabled={busy}>Test connection</Button>
      </>}
      {canSend && <LinkButton href={`/scales/export?scale=${id}`} prefetch={false}>Download file</LinkButton>}
      {canManage && <LinkButton href={`/scales/devices/${id}`}>Set up</LinkButton>}
    </div>
  );
}

export function SendAllButton({ count }: { count: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return <Button type="button" disabled={busy || !count} onClick={() => start(async () => {
    const r = await sendAllScalesAction({ locationId: null, mode: "changes" });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    const sent = r.data.filter((x) => x.ok);
    toast(r.data.length ? r.data.map((x) => `${x.name}: ${x.message}`).join(" · ") : "No connected scales", sent.length ? "success" : "error");
    router.refresh(); setTimeout(() => router.refresh(), 5000);
  })}>{busy ? "Sending…" : "Send changes to all scales"}</Button>;
}

export function JobActions({ id, status }: { id: number; status: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const go = (fn: (v: { id: number }) => Promise<{ ok: boolean; error?: { message: string } }>) => start(async () => { const r = await fn({ id }); if (!r.ok) toast(r.error?.message ?? "Something went wrong", "error"); router.refresh(); });
  return <span className="flex justify-end gap-1">
    {status === "failed" && <Button type="button" variant="secondary" disabled={busy} onClick={() => go(retryScaleJobAction)}>Try again</Button>}
    {(status === "queued" || status === "failed") && <Button type="button" variant="ghost" disabled={busy} onClick={() => go(cancelScaleJobAction)}>Cancel</Button>}
  </span>;
}

export function DeleteScaleButton({ id, name }: { id: number; name: string }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, start] = useTransition();
  return <>
    <Button type="button" variant="danger" disabled={busy} onClick={async () => {
      if (!(await ask({ title: `Remove ${name}?`, message: "The scale leaves this list and its waiting sends are cancelled. The items stay on the scale itself.", confirmLabel: "Remove scale" }))) return;
      start(async () => { const r = await deleteScaleDeviceAction({ id }); if (!r.ok) { toast(r.error.message, "error"); return; } toast("Scale removed"); router.push("/scales/devices"); });
    }}>Remove</Button>
    {confirmDialog}
  </>;
}
