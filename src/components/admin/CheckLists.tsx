import { Box, Pill } from "@/components/admin/ui";
import { fmtDateTime } from "@/lib/format";
import { differences, type Check } from "@/lib/platform/offline-check";
import { COUNTED, type PcCheck } from "@/lib/sync/pc-check";

const GROUPS = [
  { level: "block", pill: "redsoft", word: "Blocks" },
  { level: "warn", pill: "soft", word: "Note" },
  { level: "ok", pill: "grey", word: "OK" },
] as const;

/** The checks of Move to offline / Go back online (docs/40), in three boxes: what blocks, what to know, what is done. */
export function CheckLists({ checks, titles }: { checks: Check[]; titles: Record<Check["level"], string> }) {
  return GROUPS.map((g) => {
    const rows = checks.filter((c) => c.level === g.level);
    return rows.length > 0 && (
      <Box key={g.level} title={titles[g.level]}>
        <ul className="border-t border-line-soft">
          {rows.map((c) => (
            <li key={c.key} className="flex items-start gap-3 border-b border-line-soft px-3.5 py-2 last:border-b-0">
              <div className="min-w-0 flex-1"><p className="text-[13.5px] font-medium">{c.title}</p>{c.detail && <p className="text-[12.5px] text-ink-soft">{c.detail}</p>}</div>
              <Pill tone={g.pill}>{g.word}</Pill>
            </li>
          ))}
        </ul>
      </Box>
    );
  });
}

/** The steps of a move; `at` = the one to do now. */
export function MoveSteps({ steps, at }: { steps: string[]; at: number }) {
  return (
    <ol className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
      {steps.map((label, i) => <li key={label} aria-current={i === at ? "step" : undefined} className={i === at ? "font-semibold text-accent" : i < at ? "text-ink" : "text-ink-soft"}>{i + 1}. {label}{i < at ? " ✓" : ""}</li>)}
    </ol>
  );
}

/** The last count of both sides, table by table. */
export function RecordsCompared({ detail }: { detail: PcCheck | null | undefined }) {
  const counted = detail?.counted;
  if (!counted) return null;
  const differ = new Set(differences(detail).map((d) => d.key));
  return (
    <Box title={<>Records compared <span className="text-[12.5px] font-normal text-ink-soft">{fmtDateTime(counted.at)}</span></>}>
      <div className="max-lg:overflow-x-auto">
        <table className="dt"><thead><tr><th>Records</th><th className="num">On the PC</th><th className="num">On the website</th><th className="num">Total on the PC</th><th className="num">Total on the website</th><th></th></tr></thead>
          <tbody>{COUNTED.map(({ key, label }) => (
            <tr key={key}><td>{label}</td><td className="num">{counted.pc[key].n}</td><td className="num">{counted.web[key].n}</td><td className="num">{counted.pc[key].total ?? "—"}</td><td className="num">{counted.web[key].total ?? "—"}</td>
              <td>{differ.has(key) ? <Pill tone="redsoft">Different</Pill> : <Pill tone="grey">Same</Pill>}</td></tr>
          ))}</tbody></table>
      </div>
    </Box>
  );
}
