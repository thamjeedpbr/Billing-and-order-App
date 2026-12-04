/**
 * "How to connect" for a built-in provider (A-Cube, Qvalia): its plans, where to sign up, what to type here and the
 * steps — under the account form (Super admin), the company's own-provider keys and the company's Settings card.
 * Folded by default so the form stays short. Text and links: src/lib/uae/adapters/guides.ts.
 */
import { connectGuideOf } from "@/lib/uae/adapters/guides";

const A = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline underline-offset-2">{children}</a>
);

export function ConnectGuide({ adapter, forMany = false }: { adapter: string | null | undefined; forMany?: boolean }) {
  const g = connectGuideOf(adapter);
  if (!g) return null;
  return (
    <details className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-ink">
      <summary className="cursor-pointer font-semibold text-accent-2">How to connect {g.name} — plans and steps</summary>
      <div className="mt-2 flex flex-col gap-2">
        <p><span className="font-medium">Plans:</span> {g.plans.summary} <A href={g.plans.url}>See {g.name} plans</A></p>
        <p className="flex flex-wrap gap-x-4 gap-y-1"><A href={g.signup.url}>{g.signup.label}</A><A href={g.docsUrl}>API documentation</A></p>
        <p><span className="font-medium">What to type here:</span> {g.fields}</p>
        <ol className="list-decimal pl-5">{g.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        {forMany && <p className="text-ink-soft"><span className="font-medium">One account for many companies:</span> {g.forMany}</p>}
        <p className="text-ink-soft">Prices as shown on the provider&apos;s site on 4 Dec 2026 — check the link for today&apos;s.</p>
      </div>
    </details>
  );
}
