import { can, requirePermission } from "@/lib/auth/session";
import { boardJobs, repairScope, repairUsers } from "@/lib/services/repair";
import { repairSettings, statusLabels, REPAIR_OPEN } from "@/lib/services/repair-settings";
import { LinkButton, PageHeader, Toolbar } from "@/components/ui";
import { linker, str } from "@/lib/list-params";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { TechFilter } from "@/components/repairs/TechFilter";
import { RepairBoard } from "@/components/repairs/RepairBoard";
import { repairChannels } from "@/lib/services/repair-live";

/**
 * Technician board (modules/repair.md §7): one column per open status. Drag a card (or use its arrow) to move the job —
 * the same checks as the job page buttons. Live: a change at the user's locations pings the board, which refetches its cards
 * (services/repair-live.ts); without a live channel it polls every 30 s while the tab is visible.
 */
export default async function RepairBoardPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("repair.board");
  const sp = await searchParams;
  const assigned = repairScope(session) === "assigned";
  const tech = assigned ? "" : str(sp, "tech");
  const [cards, users, channels] = await Promise.all([boardJobs(session, { tech }), assigned ? Promise.resolve([]) : repairUsers(session), repairChannels(session)]);
  const link = linker("/repairs/board", { tech });
  const L = statusLabels(repairSettings(session.business!.settings));
  return (
    <div>
      <PageHeader title="Technician board" subtitle={assigned ? "Your jobs, by status" : "Open jobs by status — drag a card to move it"}
        actions={<><LinkButton href="/repairs">List</LinkButton>{can(session, "repair.create") && <LinkButton href="/repairs/new" variant="primary" hotkey="F2" data-hotkey="new">New job</LinkButton>}</>} />
      {!assigned && <Toolbar><TechFilter value={tech} users={users} baseHref={link({ tech: "" })} /><span className="text-[12.5px] text-ink-soft">{cards.length} open job{cards.length === 1 ? "" : "s"}</span></Toolbar>}
      <RepairBoard cards={cards} columns={REPAIR_OPEN.map((k) => ({ key: k, label: L[k] ?? k }))} canMove={can(session, "repair.change_status")}
        canAssign={can(session, "repair.assign_technician")} users={users} sym={session.business!.currencySymbol} channels={channels} tech={tech} />
    </div>
  );
}
