"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { fmt } from "@/components/documents/money";
import { Icon } from "@/components/shell/icons";
import { counterExpenseHeads, moneyToday } from "@/lib/services/counter-money";
import { LANGS, useT } from "@/lib/i18n";
import { TEXT_ZOOM, type DevicePrefs, type TextSize } from "../device-prefs";
import { PanelSheet } from "../PanelSheet";

export type MoneySheet = "in" | "out" | "expense" | "purchase" | "make";
type Screen = { href: string; label: string; icon: string; group: string };
type Today = { received: string; paid: string; expenses: string };

/**
 * Simple POS › MORE (docs/mockups/pos-more-and-screens.html §1): the cash register, today's money at this counter, the
 * money and stock actions as one card of equal rows, the other screens grouped with a search, and this device's
 * switches in one card. On a phone the other screens open as a page of their own.
 */
export function SimpleMore({
  sym, locationId, locationName, register, canRegister, onRegister, onSignOut, canMoney, onMoney, screens, prefs, pref, practice, canEditPrice = false, uiLocked, onClassic, canAutoPrint, onGuide, sheetOpen = false, printerLabel, onPrinter,
}: {
  /** a money / stock sheet is open over this tab: today's totals load again when it closes */
  sheetOpen?: boolean;
  sym: string;
  locationId: number;
  locationName: string;
  register: { id: number; opening: string; cash: string; sales: number } | null;
  canRegister: { open: boolean; close: boolean };
  onRegister: () => void;
  onSignOut: () => boolean;
  canMoney: { receive: boolean; pay: boolean; expense?: boolean; purchase?: boolean; makeStock?: boolean };
  onMoney: (s: MoneySheet) => void;
  screens: Screen[];
  prefs: DevicePrefs;
  pref: (name: "lang" | "textSize" | "sound" | "speak" | "print" | "preview" | "practice" | "startOn", value: string) => void;
  practice: boolean;
  /** pos.edit_price: offer "When I tap an item, type the Quantity / Price". */
  canEditPrice?: boolean;
  uiLocked: boolean;
  onClassic: () => void;
  canAutoPrint: boolean;
  /** "Printer for this counter": which one now, and the panel to change it. */
  printerLabel?: string;
  onPrinter?: () => void;
  onGuide: () => void;
}) {
  const t = useT();
  const anyMoney = canMoney.receive || canMoney.pay || canMoney.expense;
  const [today, setToday] = useState<Today | null>(null);
  const [allScreens, setAllScreens] = useState(false);
  useEffect(() => {
    if (!anyMoney || sheetOpen) return;
    let live = true;
    Promise.all([moneyToday("in", locationId), moneyToday("out", locationId), canMoney.expense ? counterExpenseHeads(locationId) : Promise.resolve(null)])
      .then(([i, o, e]) => { if (live) setToday({ received: i.total, paid: o.total, expenses: e?.today ?? "0" }); })
      .catch(() => {});
    return () => { live = false; };
  }, [anyMoney, locationId, canMoney.expense, sheetOpen]);

  const actions: Array<{ key: MoneySheet; icon: string; label: string; sub: string; on: boolean | undefined }> = [
    { key: "in", icon: "coins", label: t("Receive money"), sub: t("A customer pays what they owe"), on: canMoney.receive },
    { key: "out", icon: "wallet", label: t("Pay money"), sub: t("Pay a supplier or staff"), on: canMoney.pay },
    { key: "expense", icon: "receipt", label: t("Add expense"), sub: t("Tea, transport, rent…"), on: canMoney.expense },
    { key: "purchase", icon: "truck", label: t("Buy stock"), sub: t("From a supplier"), on: canMoney.purchase },
    { key: "make", icon: "layers", label: t("Make stock"), sub: t("Cut, mix or pack"), on: canMoney.makeStock },
  ];
  const shownActions = actions.filter((a) => a.on);

  const h3 = "mb-1.5 px-1 text-[13px] font-semibold uppercase tracking-wide text-ink-soft";
  const card = "overflow-hidden rounded-[14px] border border-line bg-white";
  const row = "flex min-h-[64px] w-full items-center gap-3 border-b border-line-soft px-4 py-2.5 text-left last:border-b-0 active:bg-brand-soft";
  const ico = "grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-brand-soft text-brand";
  const toggle = (on: boolean, onClick: () => void, label: string) => (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick} className={`relative h-[30px] w-[52px] shrink-0 rounded-full transition ${on ? "bg-accent" : "bg-line"}`}>
      <span className={`absolute top-[3px] h-6 w-6 rounded-full bg-white shadow transition-all ${on ? "right-[3px]" : "left-[3px]"}`} />
    </button>
  );
  const chip = (active: boolean) => `h-10 rounded-full px-4 text-[15px] font-semibold ${active ? "bg-brand text-white" : "bg-white ring-1 ring-line"}`;

  const registerRow = (
    <div className={`${card} flex items-center gap-3 px-4 py-3`}>
      <span className={ico}><Icon name="cash" className="h-6 w-6" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-[17px] font-semibold">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${register ? "bg-accent" : "bg-stop"}`} />
          {register ? t("Cash register is open") : t("Cash register is closed")}
        </span>
        <span className="block truncate text-[14px] text-ink-soft">{register ? t("{n} bills today · {cash} in the drawer", { n: register.sales, cash: fmt(register.cash, sym) }) : t("Open it before you start the day")}</span>
      </span>
      {(register ? canRegister.close : canRegister.open) ? (
        <button type="button" onClick={onRegister} className={`h-10 shrink-0 rounded-[10px] px-5 text-[15px] font-semibold ${register ? "border-2 border-line bg-white text-stop" : "bg-accent text-white"}`}>{register ? t("Close") : t("Open")}</button>
      ) : (
        <Link href="/register" className="shrink-0 text-[15px] font-semibold text-accent">{t("View")} ›</Link>
      )}
    </div>
  );

  return (
    <section className="flex-1 overflow-auto bg-zebra/40 p-5 max-sm:p-3">
      <div className="mb-3 flex items-baseline justify-between gap-3 px-1">
        <h2 className="truncate text-[20px] font-bold">{locationName}</h2>
      </div>
      <div className="grid gap-5 md:grid-cols-[1.15fr_1fr] md:items-start max-sm:gap-3">
        <div className="grid gap-4 max-sm:gap-3">
          {registerRow}
          {anyMoney && (
            <div>
              <div className={h3}>{t("Today at this counter")}</div>
              <div className={`${card} grid grid-cols-3 divide-x divide-line-soft`}>
                {[
                  { label: t("Received"), v: today?.received, blue: true },
                  { label: t("Paid out"), v: today?.paid },
                  { label: t("Expenses"), v: today?.expenses },
                ].map((c) => (
                  <div key={c.label} className="px-4 py-3 max-sm:px-3">
                    <div className="text-[13px] text-ink-soft">{c.label}</div>
                    <div className={`truncate text-[19px] font-bold tabular-nums max-sm:text-[16px] ${c.blue ? "text-accent" : ""}`}>{c.v == null ? "…" : fmt(c.v, sym)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {shownActions.length > 0 && (
            <div>
              <div className={h3}>{t("Money and stock")}</div>
              <div className={card}>
                {shownActions.map((a) => (
                  <button key={a.key} type="button" onClick={() => onMoney(a.key)} className={row}>
                    <span className={ico}><Icon name={a.icon} className="h-6 w-6" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[17px] font-semibold">{a.label}</span>
                      <span className="block truncate text-[14px] text-ink-soft">{a.sub}</span>
                    </span>
                    <Icon name="chevron" className="h-5 w-5 shrink-0 -rotate-90 text-ink-soft" />
                  </button>
                ))}
              </div>
            </div>
          )}
          {screens.length > 0 && (
            <button type="button" onClick={() => setAllScreens(true)} className={`${card} ${row} md:hidden`}>
              <span className={ico}><Icon name="apps" className="h-6 w-6" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-semibold">{t("Other screens")}</span>
                <span className="block truncate text-[14px] text-ink-soft">{t("Bills, stock, expenses… {n} screens", { n: screens.length })}</span>
              </span>
              <Icon name="chevron" className="h-5 w-5 shrink-0 -rotate-90 text-ink-soft" />
            </button>
          )}
        </div>

        <div className="grid gap-4 max-sm:gap-3">
          {screens.length > 0 && (
            <div className="max-md:hidden">
              <div className={h3}>{t("Other screens")}</div>
              <div className={card}><ScreenList screens={screens} limit={8} /></div>
            </div>
          )}
          <div>
            <div className={h3}>{t("This device")}</div>
            <div className={card}>
              {canAutoPrint && (
                <div className={`${row} active:bg-white`}>
                  <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Print the receipt")}</span><span className="block text-[13.5px] text-ink-soft">{t("After each bill the receipt prints by itself")}</span></span>
                  {toggle(prefs.print, () => pref("print", prefs.print ? "0" : "1"), t("Print the receipt"))}
                </div>
              )}
              {canAutoPrint && prefs.print && (
                <div className={`${row} active:bg-white`}>
                  <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Show print preview")}</span><span className="block text-[13.5px] text-ink-soft">{t("See the receipt first, then tap Print. Off: it prints straight away")}</span></span>
                  {toggle(prefs.preview, () => pref("preview", prefs.preview ? "0" : "1"), t("Show print preview"))}
                </div>
              )}
              {onPrinter && (
                <button type="button" onClick={onPrinter} className={row}>
                  <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Printer for this counter")}</span><span className="block truncate text-[13.5px] text-ink-soft">{printerLabel}</span></span>
                  <Icon name="chevron" className="h-5 w-5 shrink-0 -rotate-90 text-ink-soft" />
                </button>
              )}
              <div className={`${row} active:bg-white`}>
                <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Practice mode")}</span><span className="block text-[13.5px] text-ink-soft">{t("Try selling without saving anything — no bills, no stock, no money")}</span></span>
                {toggle(practice, () => pref("practice", practice ? "0" : "1"), t("Practice mode"))}
              </div>
              <div className={`${row} active:bg-white`}>
                <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Sounds")}</span><span className="block text-[13.5px] text-ink-soft">{t("A tick when an item is added and a chime when a token is ready")}</span></span>
                {toggle(prefs.sound, () => pref("sound", prefs.sound ? "0" : "1"), t("Sounds"))}
              </div>
              <div className={`${row} active:bg-white`}>
                <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Speak the total")}</span><span className="block text-[13.5px] text-ink-soft">{t("After each bill the tablet says the change or the total out loud")}</span></span>
                {toggle(prefs.speak, () => pref("speak", prefs.speak ? "0" : "1"), t("Speak the total"))}
              </div>
              {canEditPrice && (
                <div className="border-b border-line-soft px-4 py-3">
                  <div className="text-[16px] font-semibold">{t("When I tap an item, type the")}</div>
                  <div className="mb-2 text-[13.5px] text-ink-soft">{t("Where the cursor starts in the item sheet")}</div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => pref("startOn", "qty")} className={chip(!prefs.startOnPrice)}>{t("Quantity")}</button>
                    <button type="button" onClick={() => pref("startOn", "price")} className={chip(prefs.startOnPrice)}>{t("Price")}</button>
                  </div>
                </div>
              )}
              <div className="border-b border-line-soft px-4 py-3">
                <div className="mb-2 text-[16px] font-semibold">{t("Language")}</div>
                <div className="flex flex-wrap gap-2">{LANGS.map((l) => <button key={l.code} type="button" onClick={() => pref("lang", l.code)} className={chip(prefs.lang === l.code)}>{l.label}</button>)}</div>
              </div>
              <div className="border-b border-line-soft px-4 py-3">
                <div className="mb-2 text-[16px] font-semibold">{t("Text size")}</div>
                <div className="flex flex-wrap gap-2">
                  {(["normal", "large", "xl"] as TextSize[]).map((sz) => (
                    <button key={sz} type="button" onClick={() => pref("textSize", sz)} className={chip(prefs.textSize === sz)} style={{ fontSize: `${15 * TEXT_ZOOM[sz]}px` }}>{sz === "normal" ? t("Normal") : sz === "large" ? t("Large") : t("Extra large")}</button>
                  ))}
                </div>
              </div>
              <button type="button" onClick={onGuide} className={row}>
                <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Show me how")}</span><span className="block text-[13.5px] text-ink-soft">{t("The five steps of a sale, one screen each")}</span></span>
                <Icon name="chevron" className="h-5 w-5 shrink-0 -rotate-90 text-ink-soft" />
              </button>
              {!uiLocked && (
                <button type="button" onClick={onClassic} className={row}>
                  <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">{t("Use the classic screen on this device")}</span><span className="block text-[13.5px] text-ink-soft">{t("Dense layout with keyboard hotkeys. Switch back any time from its top bar.")}</span></span>
                  <Icon name="chevron" className="h-5 w-5 shrink-0 -rotate-90 text-ink-soft" />
                </button>
              )}
              <a href="/logout" onClick={(e) => { if (!onSignOut()) e.preventDefault(); }} className={row}>
                <span className="grid h-8 w-8 shrink-0 place-items-center text-ink-soft"><Icon name="logout" className="h-5 w-5" /></span>
                <span className="flex-1 text-[16px] font-semibold">{t("Sign out")}</span>
              </a>
            </div>
          </div>
        </div>
      </div>
      {allScreens && (
        <PanelSheet title={t("Other screens")} onClose={() => setAllScreens(false)}>
          <div className={card}><ScreenList screens={screens} /></div>
        </PanelSheet>
      )}
    </section>
  );
}

/**
 * The other screens this user may open, grouped as in the menu, with a search. `limit`: show the screens used here
 * lately (this device) — or the first ones — and an "All n screens" row; a search always looks through all of them.
 */
function ScreenList({ screens, limit }: { screens: Screen[]; limit?: number }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [all, setAll] = useState(!limit);
  const recent = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("pos_recent_screens") ?? "[]") as string[]; } catch { return []; }
  }, []);
  const term = q.trim().toLowerCase();
  const found = term ? screens.filter((s) => t(s.label).toLowerCase().includes(term) || t(s.group).toLowerCase().includes(term)) : screens;
  const lately = !term && !all ? recent.map((h) => screens.find((s) => s.href === h)).filter((s): s is Screen => !!s).slice(0, 4) : [];
  const shown = term || all ? found : found.slice(0, Math.max(0, (limit ?? 0) - lately.length)).filter((s) => !lately.includes(s));
  const groups: Array<[string, Screen[]]> = [];
  for (const s of shown) {
    const g = groups.find((x) => x[0] === s.group);
    if (g) g[1].push(s); else groups.push([s.group, [s]]);
  }
  const remember = (href: string) => {
    try { localStorage.setItem("pos_recent_screens", JSON.stringify([href, ...recent.filter((h) => h !== href)].slice(0, 8))); } catch {}
    // the screen opened shows "Back to POS" (AppShell)
    try { sessionStorage.setItem("pos_return", "1"); } catch {}
  };
  const link = (s: Screen) => (
    <Link key={s.href} href={s.href} onClick={() => remember(s.href)} className="flex min-h-[48px] items-center gap-3 px-4 text-[15.5px] font-medium active:bg-brand-soft">
      <Icon name={s.icon} className="h-5 w-5 shrink-0 text-brand" />
      <span className="min-w-0 flex-1 truncate">{t(s.label)}</span>
    </Link>
  );
  const grp = "bg-zebra/60 px-4 pb-1 pt-2.5 text-[12.5px] font-semibold uppercase tracking-wide text-ink-soft";
  return (
    <>
      <div className="px-3 pb-1 pt-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder={t("Find a screen")} className="h-10 w-full rounded-[10px] border border-line px-3 text-[15px] outline-none focus:border-accent" />
      </div>
      {lately.length > 0 && <><div className={grp}>{t("Used here lately")}</div>{lately.map(link)}</>}
      {groups.map(([g, list]) => (
        <div key={g}>
          <div className={grp}>{t(g)}</div>
          {list.map(link)}
        </div>
      ))}
      {term && found.length === 0 && <div className="px-4 py-6 text-center text-[15px] text-ink-soft">{t("Nothing found")}</div>}
      {!term && !all && screens.length > shown.length + lately.length && (
        <button type="button" onClick={() => setAll(true)} className="w-full border-t border-line-soft px-4 py-3 text-left text-[15px] font-semibold text-accent">{t("All {n} screens", { n: screens.length })}</button>
      )}
    </>
  );
}
