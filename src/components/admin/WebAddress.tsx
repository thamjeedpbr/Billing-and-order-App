"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Box, Pill } from "@/components/admin/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { saveBusinessAddresses } from "@/lib/services/platform";

type Address = { kind: "subdomain" | "domain"; host: string; live: boolean; checked: boolean; error: string | null };

/** docs/45: a company's own web addresses — its subdomain and its own domain — and whether the server serves them yet. */
export function WebAddress({ businessId, subdomain, baseDomain, serverIp, addresses }: {
  businessId: number; subdomain: string | null; baseDomain: string | null; serverIp: string | null; addresses: Address[];
}) {
  const [open, setOpen] = useState(false);
  const domain = addresses.find((a) => a.kind === "domain");
  const rows: Address[] = [...addresses].sort((a, b) => a.kind.localeCompare(b.kind));
  // a subdomain given before the server listed it
  if (subdomain && baseDomain && !rows.some((a) => a.kind === "subdomain")) rows.push({ kind: "subdomain", host: `${subdomain}.${baseDomain}`, live: false, checked: false, error: null });
  return (
    <Box title={<span className="flex w-full items-center gap-2">Web address
      <button type="button" onClick={() => setOpen(true)} className="ml-auto h-7 rounded-md border border-line bg-white px-2.5 text-[12.5px] font-semibold hover:bg-zebra">{rows.length ? "Change" : "Add"}</button></span>} pad>
      {rows.length === 0 ? <p className="text-[13px] text-ink-soft">It signs in at the shared address. Add a subdomain or its own domain to give it a sign-in page of its own.</p> : (
        <ul className="flex flex-col gap-2.5 text-[13.5px]">{rows.map((a) => (
          <li key={a.host}>
            <div className="flex items-center gap-2">
              {a.live ? <a href={`https://${a.host}`} target="_blank" rel="noreferrer" className="min-w-0 truncate text-accent hover:underline">{a.host}</a> : <span className="min-w-0 truncate">{a.host}</span>}
              <span className="ml-auto shrink-0"><Pill tone={a.live ? "blue" : a.error ? "redsoft" : "grey"}>{a.live ? "Working" : a.error ? "Not working yet" : "Waiting for the server"}</Pill></span>
            </div>
            {!a.live && a.error && <p className="mt-1 text-[12.5px] text-stop">{a.error}</p>}
            {!a.live && a.kind === "domain" && <DnsStep host={a.host} serverIp={serverIp} />}
          </li>
        ))}</ul>
      )}
      {open && <EditAddress businessId={businessId} subdomain={subdomain} domain={domain?.host ?? null} baseDomain={baseDomain} serverIp={serverIp} onClose={() => setOpen(false)} />}
    </Box>
  );
}

function DnsStep({ host, serverIp }: { host: string; serverIp: string | null }) {
  return <p className="mt-1 text-[12.5px] text-ink-soft">Where the domain is managed, add a DNS record: type <b>A</b>, name <b>{host}</b>, value <b className="font-mono">{serverIp ?? "this server's IP address"}</b>. On Cloudflare choose “DNS only”.</p>;
}

function EditAddress({ businessId, subdomain, domain, baseDomain, serverIp, onClose }: { businessId: number; subdomain: string | null; domain: string | null; baseDomain: string | null; serverIp: string | null; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    start(async () => {
      const r = await saveBusinessAddresses({ businessId, subdomain: String(f.get("subdomain") ?? subdomain ?? ""), domain: String(f.get("domain") ?? "") });
      if (!r.ok) { setErrors(Object.fromEntries(Object.entries(r.error.fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? ""]))); toast(r.error.message, "error"); return; }
      toast("Saved. The server sets it up within a few minutes.");
      onClose();
      router.refresh();
    });
  };
  const input = "h-9 w-full rounded-lg border border-line bg-white px-2.5 text-[14px] text-ink";
  return (
    <Modal title="Web address" onClose={onClose} width="w-[520px]">
      <form onSubmit={submit} className="flex flex-col gap-3.5">
        {baseDomain && (
          <label className="flex flex-col gap-1 text-[12.5px] text-ink-soft">Subdomain
            <span className="flex items-center gap-1.5"><input name="subdomain" defaultValue={subdomain ?? ""} placeholder="e.g. rahmanstores" autoCapitalize="none" spellCheck={false} className={input} /><span className="shrink-0 text-[13px]">.{baseDomain}</span></span>
            {errors.subdomain && <span className="text-stop">{errors.subdomain}</span>}
          </label>
        )}
        <div className="flex flex-col gap-1">
          <label className="flex flex-col gap-1 text-[12.5px] text-ink-soft">Own domain
            <input name="domain" defaultValue={domain ?? ""} placeholder="e.g. erp.theirshop.com" autoCapitalize="none" spellCheck={false} className={input} />
            {errors.domain && <span className="text-stop">{errors.domain}</span>}
          </label>
          <DnsStep host={domain ?? "erp.theirshop.com"} serverIp={serverIp} />
        </div>
        {(subdomain || domain) && <p className="text-[12.5px] text-ink-soft">Changing or clearing an address stops the old one, including customer links and QR codes already sent or printed with it.</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-line bg-white px-3.5 text-[14px] font-semibold">Cancel</button>
          <button disabled={pending} className="h-9 rounded-lg bg-brand px-3.5 text-[14px] font-semibold text-white disabled:opacity-60">{pending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
