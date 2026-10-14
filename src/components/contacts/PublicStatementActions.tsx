"use client";
import { useState } from "react";
import { printPage } from "@/lib/desktop";

/** Print / save as PDF, and the phone share sheet when the browser has one (public statement page). */
export function StatementToolbar({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = window.location.href;
    if (navigator.share) { try { await navigator.share({ title, url }); } catch { /* closed the sheet */ } return; }
    await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1800);
  };
  const btn = "inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 text-[13px] font-semibold text-ink hover:bg-zebra sm:flex-none";
  return (
    <div className="flex gap-2 print:hidden">
      <button type="button" onClick={() => printPage()} className={btn}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden><path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2M7 14h10v7H7z" /></svg>
        Print / PDF
      </button>
      <button type="button" onClick={() => void share()} className={btn}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v14" /></svg>
        {copied ? "Link copied" : "Share"}
      </button>
    </div>
  );
}

/** UPI id with a copy button, for people paying from another device or a bank app. */
export function CopyUpi({ upiId }: { upiId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" onClick={async () => { await navigator.clipboard.writeText(upiId); setCopied(true); setTimeout(() => setCopied(false), 1800); }}
      className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-mono text-[12.5px] text-white/90 hover:bg-white/10" title="Copy UPI ID">
      {upiId}
      <span className="rounded bg-white/15 px-1.5 py-px font-sans text-[10.5px] font-semibold">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
