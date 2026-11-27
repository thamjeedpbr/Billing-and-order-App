"use client";
import { Badge, Select } from "@/components/ui";
import { CATEGORY_LABEL, conditionScore, GRADES, gradeLabel, INCLUDED_ITEMS, suggestGrade, type GradeBand, type QuestionCategory, type ConditionQuestion } from "@/lib/services/used-devices-config";

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");
export type Answers = Record<string, boolean | null>;

/**
 * Condition checklist (modules/used-devices.md §1): yes / no per question in four groups. "Yes" = the problem is
 * there and takes its weight off the score; the grade is suggested from the score and staff may override it.
 */
export function ConditionChecklist({ questions, grades, answers, onAnswers, grade, onGrade }: {
  questions: ConditionQuestion[]; grades: GradeBand[]; answers: Answers; onAnswers: (a: Answers) => void; grade: string | null; onGrade: (g: string | null) => void;
}) {
  const score = conditionScore(questions, answers);
  const suggested = suggestGrade(grades, score);
  const groups = (Object.keys(CATEGORY_LABEL) as QuestionCategory[]).map((c) => ({ c, qs: questions.filter((q) => q.category === c) })).filter((g) => g.qs.length);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
        <span className="text-ink-soft">Score</span><b>{score}</b>
        <span className="text-ink-soft">· Suggested grade</span><Badge tone={suggested === "D" ? "red" : "blue"}>{suggested} · {gradeLabel(grades, suggested)}</Badge>
        <span className="flex-1" />
        <label className="flex items-center gap-2"><span className="text-ink-soft">Grade</span>
          <Select value={grade ?? ""} onChange={(e) => onGrade(e.target.value || null)} className="!w-44" aria-label="Grade">
            <option value="">Use suggested ({suggested})</option>
            {GRADES.map((g) => <option key={g} value={g}>{g} · {gradeLabel(grades, g)}</option>)}
          </Select>
        </label>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {groups.map(({ c, qs }) => (
          <div key={c} className="rounded-lg border border-line-soft">
            <div className="border-b border-line-soft bg-zebra px-3 py-1.5 text-[13px] font-semibold">{CATEGORY_LABEL[c]}</div>
            <ul>
              {qs.map((q) => {
                const v = answers[q.key];
                const set = (x: boolean | null) => onAnswers({ ...answers, [q.key]: x });
                return (
                  <li key={q.key} className="flex items-center gap-2 border-b border-line-soft px-3 py-1 last:border-0">
                    <span className={cx("flex-1 text-[13.5px]", v === true && "font-semibold text-stop")}>{q.label}</span>
                    <span className="inline-flex overflow-hidden rounded-md border border-line text-[12.5px]">
                      <button type="button" onClick={() => set(v === true ? null : true)} aria-pressed={v === true} className={cx("px-2.5 py-1", v === true ? "bg-stop text-white" : "hover:bg-zebra")}>Yes</button>
                      <button type="button" onClick={() => set(v === false ? null : false)} aria-pressed={v === false} className={cx("border-l border-line px-2.5 py-1", v === false ? "bg-brand text-white" : "hover:bg-zebra")}>No</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

/** "Came with" chips: the device type's items, plus any saved earlier that the type no longer lists. */
export function IncludedChips({ items = INCLUDED_ITEMS, value, onChange }: { items?: readonly string[]; value: string[]; onChange: (v: string[]) => void }) {
  const all = [...items, ...value.filter((v) => !items.includes(v))];
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((i) => {
        const on = value.includes(i);
        return <button key={i} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== i) : [...value, i])}
          className={cx("h-8 rounded-full border px-3 text-[13px] capitalize", on ? "border-accent bg-brand-soft font-semibold text-accent-2" : "border-line bg-white text-ink-soft hover:border-[#b9c6d8]")}>{on ? "✓ " : ""}{i}</button>;
      })}
    </div>
  );
}
