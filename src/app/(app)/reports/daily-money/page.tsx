import { redirect } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { allBranchesDay, dayPage } from "@/lib/services/money-days";
import { DailyMoney, DayPick } from "@/components/money/DailyMoney";
import { AllBranchesMoney } from "@/components/money/AllBranchesMoney";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { str, type SPRec } from "@/lib/list-params";

const TITLE: Record<string, string> = { start: "Start the day", close: "Close the day", verify: "Verify the day" };

/** What came in and went out of a branch on a day, and its steps (docs/modules/payments.md §3f). `?branch=` (or `all`), `?date=`, `?step=start|close|verify`. */
export default async function Page({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requireSession();
  const sp = await searchParams, date = str(sp, "date"), step = str(sp, "step");
  const back = { href: "/reports", label: "Reports" };
  if (!["account.day_view", "account.day_count", "account.day_verify"].some((k) => can(session, k))) redirect("/reports");
  const p = await dayPage(session, { branch: Number(str(sp, "branch")) || null, date });
  if (!p) return <div><PageHeader title="Daily money report" back={back} /><EmptyState title="No branch is set for you" hint="Ask the owner to give your user a branch under Settings, Users." action={<LinkButton href="/dashboard">Back</LinkButton>} /></div>;
  if (str(sp, "branch") === "all" && p.everyBranch) {
    const all = await allBranchesDay(session, date);
    return (<div><PageHeader title="Daily money report" back={back} desc="Every branch on one day, and how much of each master account came from which branch." />
      <DayPick branches={p.branches} branch="all" day={all.day} today={all.today} all />
      <div className="mb-3 -mt-1"><LinkButton href={`/print/daily-money?branch=all&date=${all.day}`} target="_blank" prefetch={false}>Print</LinkButton></div>
      <AllBranchesMoney {...all} /></div>);
  }
  return (<div><PageHeader title={TITLE[step] ?? "Daily money report"} back={step ? { href: `/reports/daily-money?branch=${p.branchId}${p.day === p.today ? "" : `&date=${p.day}`}`, label: "Daily money report" } : back} desc={step ? "" : "What came in and went out of each account, and the count at the start and end of the day."} />
    <DailyMoney {...p} step={step || null} canExport={can(session, "report.export")} /></div>);
}
