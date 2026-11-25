import { Pill } from "./ui";

const MB = 1024 * 1024;
export const fmtBytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= MB ? `${Math.round(n / MB)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * "212 MB of 450 MB" with a bar (docs/29 §5a): blue, red from 80% ("Getting full") and a red pill at 95% ("Full").
 * No limit: just the size.
 */
export function SizeBar({ bytes, limitMb, estimated = false, compact = false }: { bytes: number | null | undefined; limitMb: number | null | undefined; estimated?: boolean; compact?: boolean }) {
  if (bytes == null) return <span className="text-ink-soft">Not measured yet</span>;
  const share = limitMb ? bytes / (limitMb * MB) : null;
  const tag = share == null ? null : share >= 0.95 ? "Full" : share >= 0.8 ? "Getting full" : null;
  return (
    <span className="block min-w-[120px]">
      <span className={share != null && share >= 0.8 ? "font-semibold text-stop" : ""}>{fmtBytes(bytes)}</span>
      {limitMb ? <span className="text-[12px] text-ink-soft"> of {limitMb} MB{estimated ? " · est." : ""}</span> : estimated ? <span className="text-[12px] text-ink-soft"> · est.</span> : null}
      {tag && !compact && <> <Pill tone={tag === "Full" ? "red" : "redsoft"}>{tag}</Pill></>}
      {share != null && <span className="mt-1 block h-[5px] overflow-hidden rounded bg-line-soft"><i className={`block h-full rounded ${share >= 0.8 ? "bg-stop" : "bg-accent"}`} style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} /></span>}
    </span>
  );
}
