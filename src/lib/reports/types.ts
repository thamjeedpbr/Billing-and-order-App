import type { Session } from "@/lib/auth/session";
import type { TaxSystem } from "@/lib/tax-system";

/**
 * modules/reports.md — one engine, many reports. A report is a definition (`ReportDef`) whose `run` returns a
 * `ReportResult`: columns, rows, an optional totals row and KPI tiles. The page, the CSV export and the print view all
 * render the same result, so a report is written once as SQL and gets date presets, location filter, sort, export,
 * print and a shareable URL for free.
 */

export type ColKind = "text" | "money" | "qty" | "int" | "date" | "datetime" | "pct" | "mono" | "bar";
export type Column = {
  key: string;
  label: string;
  kind?: ColKind;                 // default text
  /** Row field holding a link for this cell (e.g. `_href`). */
  href?: string;
  /** Right-align and tabular numbers — implied by numeric kinds. */
  num?: boolean;
  /** Skip in the totals row even though numeric (e.g. a unit price). */
  noTotal?: boolean;
  /** Left out of the phone's cards: a statement's column per branch, where the phone shows one (the branch picked, or all). */
  wideOnly?: boolean;
  /** An empty cell stays empty instead of reading 0 (a branch without a target). */
  blank?: boolean;
  /** On screen and in print, rows are grouped under a heading row per value of this column (while unsorted); CSV keeps it a column. */
  group?: boolean;
  /** With `group`: the heading row is a tinted band (a deal over its items), not plain bold text. */
  band?: boolean;
  /** Shown in red when it is above / below zero (overdue jobs, a loss). */
  warn?: "above" | "below";
  /** Phones: the figure beside the row's name on its card (else a total or the last amount). */
  figure?: boolean;
  /** Row field holding another kind for this cell: a table whose rows are different figures (money, a count, a %). */
  kindKey?: string;
  /** Row field holding a panel key: the cell opens the report's side panel (`ReportDef.panel`, `?m=<key>`). */
  panel?: string;
};
/**
 * `bar`: how much of a target is reached, in %. The row also holds `<key>_mark` (where it should be today, in %),
 * `<key>_note` ("On track") and `<key>_bad` (1 = behind). A blank cell reads "No target".
 */
export type Cell = string | number | null | undefined;
/** `_strong: 1` = a bold line (a total inside the table). */
export type Row = Record<string, Cell>;
export type Kpi = { label: string; value: string; kind?: "money" | "int" | "qty" | "text" | "pct"; hint?: string; tone?: "neutral" | "green" | "amber" | "red" | "blue" };

/** A further table under a report's main one, with its own columns. Never sorted, never capped. */
export type ReportSection = Pick<ReportResult, "columns" | "rows" | "totals" | "note"> & { title: string };

export type ReportResult = {
  /** Heading over the main table, when the report has more than one. */
  title?: string;
  /** More tables of the same report, one under the other (screen, print and CSV). */
  sections?: ReportSection[];
  /** The rows have an order of their own (a statement): no sorting by column. */
  fixed?: boolean;
  columns: Column[];
  rows: Row[];
  /** Sticky footer; missing keys render blank. Omit to let the table sum numeric columns itself. */
  totals?: Row | null;
  kpis?: Kpi[];
  /** One line under the toolbar: what the figures mean, or a cap that was hit. */
  note?: string;
  /** Rows were capped by the query. */
  truncated?: boolean;
  /** When capped: how many rows the whole window has (set by runReport). */
  count?: number;
  /**
   * When capped: the narrow copy of every row (`capRows`' `all`). runReport sums the numeric columns over it for the
   * totals row, counts it, and drops it — it never reaches the page.
   */
  whole?: Row[];
};

/**
 * A report's side panel (a bottom sheet on a phone), opened by a row (`Column.panel`) as `?m=<key>` on the report's URL:
 * figures, an optional worked-out sum ("how its net profit is worked out"), then tabs of small tables.
 */
export type ReportPanel = {
  title: string; subtitle?: string;
  kpis?: Kpi[];
  /** the sum, line by line: `less` lines (amount as a positive figure) are taken off, `total` lines are results */
  steps?: Array<{ label: string; amount: string; less?: boolean; total?: boolean }>;
  tabs: Array<{ label: string; result: ReportResult }>;
  links?: Array<{ label: string; href: string }>;
  /** the profit-by-module split setting (shared costs panel), for users who may change business settings */
  settings?: { kind: "pl-split"; split: string; fixed: Record<string, number | undefined>; modules: Array<{ value: string; label: string }> };
};

export type FilterOption = { value: string; label: string; /** second line in a searchable picker (a phone number); searched too */ hint?: string; /** shown on the right in a searchable picker, not searched (money with us) */ aside?: string };
/** An extra select rendered in the toolbar; its value arrives in `filters.params[key]`. */
export type ParamDef = { key: string; label: string; options: FilterOption[]; default?: string; /** Blank option label when optional. */ any?: string; /** Only shown (and applied) in these views. */ views?: string[]; /** A type-to-search picker instead of a plain select (many options: investors, customers). */ search?: boolean };

/** One tab of a multi-view report; `run` receives it as `filters.view`. */
export type ReportView = { value: string; label: string; hint: string; /** Placeholder of a free-text search box (arrives as `filters.q`); omit for no box. */ search?: string; /** This tab shows things as they are now: no date range on it. */ undated?: boolean };

export type RangeKey = "today" | "yesterday" | "week" | "month" | "this_month" | "last_month" | "quarter" | "fy" | "all";

export type ReportFilters = {
  /** ISO dates in the business's time zone, inclusive. Empty strings when the report is undated or range = all. */
  from: string; to: string;
  range: RangeKey | "custom";
  locationId: number | null;
  params: Record<string, string>;
  /** Business time zone (window bounds and daily grouping). */
  tz: string;
  /** The hour the shop's day starts (Settings › POS settings); absent or 0 = midnight. Tax returns and account books keep the calendar. */
  dayStart?: number;
  sort: string;
  /** Chosen `ReportDef.views` value (the first view when the report has several), "" otherwise. */
  view: string;
  /** Free-text search of the current view (trimmed, "" when none). */
  q: string;
  /** Rows to return instead of the report's own screen cap (the CSV export asks for EXPORT_MAX). Never from the URL. */
  rowCap?: number;
};

export type ReportGroup = "branches" | "sales" | "purchases" | "stock" | "contacts" | "payments" | "tax" | "profit" | "expenses" | "manufacturing" | "kitchen" | "lanes" | "repair" | "used" | "rental" | "investments" | "staff" | "activity";

export type ReportDef = {
  slug: string;
  title: string;
  group: ReportGroup;
  description: string;
  /** Registered permission key (`src/lib/auth/permissions.ts`); `a|b` = either opens it (the report narrows "own" itself). */
  perm: string;
  /** Optional module that must be enabled in `businesses.enabled_modules`. */
  module?: string;
  /** Only for businesses on these tax systems (lib/tax-system.ts): the GST reports for GST, the VAT return for VAT. */
  taxSystems?: TaxSystem[];
  /** Only for businesses in these countries (ISO code): the UAE's VAT 201, say. */
  countries?: string[];
  /** false = no date range (a snapshot such as current stock). */
  dated?: boolean;
  defaultRange?: RangeKey;
  /** Date buttons on the toolbar, instead of the usual today · yesterday · 7 days · 30 days · this month · FY. */
  ranges?: RangeKey[];
  /** Whole-business figures that can't be split by branch: only for people who see every branch (`seesAllBranches`). */
  everyBranch?: boolean;
  /** Hide the location select (figures are not per location). */
  noLocation?: boolean;
  /** Extra selects; resolved per request so options can come from the DB. */
  params?: (session: Session) => Promise<ParamDef[]>;
  /** Alternate layouts of the same figures (e.g. invoice-wise vs item-wise), shown as tabs; the first is the default. */
  views?: ReportView[];
  /** The views this user gets, when they differ by permission or module (`views` lists them all); none = the report is not theirs. Use the report through `reportFor()`. */
  viewsFor?: (session: Session) => ReportView[];
  /** Phones: keep the tabs on the page instead of in the filter sheet. */
  tabsOnPhone?: boolean;
  /** A related screen or the drill-down list. */
  /** header buttons; `perm` hides one from users who can't open it (can() checks the module too) */
  links?: Array<{ label: string; href: string; perm?: string }>;
  /** External page instead of the generic runner (the lane report keeps its own tabs). */
  href?: string;
  run?: (session: Session, f: ReportFilters) => Promise<ReportResult>;
  /** The side panel a row opens (`Column.panel`); null = no such panel. Same filters as `run`. */
  panel?: (session: Session, f: ReportFilters, key: string) => Promise<ReportPanel | null>;
  /** Page subtitle instead of the date window (an undated report that picks its own period, e.g. a GST return). */
  subtitle?: (f: ReportFilters) => string;
  /** A file other than the CSV, built from the same filters: a button on the page, served by `/reports/<slug>/download`. Needs `report.export`. */
  download?: { label: string; run: (session: Session, f: ReportFilters) => Promise<{ filename: string; type: string; body: string } | { error: string }> };
  /** "Download PDF": the sections to draw (lib/pdf/report-pdf.ts, in the browser). Opens for anyone who can open the report, like Print. */
  pdf?: (session: Session, f: ReportFilters) => Promise<ReportPdfData | { error: string }>;
};

/** What a report's PDF holds: a heading, a few figures, then one or more ruled tables. Cells are plain text. */
export type ReportPdfData = {
  filename: string;
  business: { name: string; address: string | null; taxLabel: string | null; taxNumber: string | null };
  title: string; who?: string; period: string;
  figures?: Array<{ label: string; value: string }>;
  sections: Array<{
    heading: string;
    /** widths are relative; `right` for numbers */
    columns: Array<{ label: string; w: number; right?: boolean }>;
    rows: Array<{ cells: string[]; band?: boolean; bold?: boolean }>;
    empty?: string;
  }>;
  foot?: string;
};

export const GROUP_LABELS: Record<ReportGroup, string> = {
  branches: "Branches", sales: "Sales", purchases: "Purchases", stock: "Stock", contacts: "Contacts", payments: "Payments & accounts",
  tax: "Tax", profit: "Profit", expenses: "Expenses", manufacturing: "Manufacturing", kitchen: "Kitchen & orders", lanes: "Lanes", repair: "Repairs", used: "Used devices", rental: "Rentals", investments: "Investments", staff: "Staff & HR", activity: "Activity",
};
