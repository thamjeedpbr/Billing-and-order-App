"use client";
import { useEffect, useRef, useState, type ComponentType, type FocusEvent, type KeyboardEvent } from "react";
import type { CountryRow } from "@/lib/countries";
import { checkNational, digitsOnly, phonePlaceholder } from "@/lib/phone-core";
import { useBusinessCountry } from "./CountryContext";

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");
type ListProps = { selected: CountryRow; home: CountryRow; anchor: HTMLElement | null; onPick: (c: CountryRow) => void; onClose: () => void };

/**
 * Every phone field (docs/06 §17): a country-code button that starts on the business's own country (+91 for an Indian
 * business, +966 for a Saudi one…) and the number beside it. Only that one country is loaded; the list of all countries
 * is fetched the first time the code is clicked. The same check the server makes runs when the field is left.
 *
 * Submits (hidden input `name`, and `onPhoneChange`): the number as typed for the business's own country, or
 * "+<code><digits>" for another — the server stores it as docs/06 §17 says.
 */
export function PhoneInput({ name, defaultValue, required, className, wrapClassName, placeholder, autoFocus, onPhoneChange, onPhoneBlur, onKeyDown, id }: {
  name?: string; defaultValue?: string | null; required?: boolean; className?: string; wrapClassName?: string; placeholder?: string; autoFocus?: boolean; id?: string;
  onPhoneChange?: (value: string) => void; onPhoneBlur?: (value: string) => void; onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const home = useBusinessCountry();
  const initial = String(defaultValue ?? "").trim();
  const homePrefix = `+${home.dialCode}`;
  const foreign = initial.startsWith("+") && !initial.replace(/\s/g, "").startsWith(homePrefix);
  const [country, setCountry] = useState<CountryRow>(home);
  const [text, setText] = useState(foreign ? initial : initial.startsWith(homePrefix) ? initial.slice(homePrefix.length).trim() : initial);
  const [err, setErr] = useState<string | null>(null);
  const [List, setList] = useState<ComponentType<ListProps> | null>(null);
  const [open, setOpen] = useState(false);
  const [row, setRow] = useState<HTMLDivElement | null>(null); const input = useRef<HTMLInputElement>(null);
  // focus leaving the number for the code button / list is not "done typing": no "required" error yet
  const picking = useRef(false);

  // a saved number from another country: load the list once to find its country, then show it split
  useEffect(() => {
    if (!foreign) return;
    let live = true;
    void import("@/lib/countries").then(({ countryByDialPrefix }) => {
      const c = countryByDialPrefix(digitsOnly(initial));
      if (live && c) { setCountry(c); setText(digitsOnly(initial).slice(c.dialCode.length)); }
    });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, for the starting value

  const valueFor = (t: string, c: CountryRow) => (!t.trim() ? "" : c.id === home.id ? t.trim() : t.trim().startsWith("+") ? t.trim() : `+${c.dialCode}${digitsOnly(t)}`);
  const value = valueFor(text, country);
  const check = (t: string, c: CountryRow) => {
    if (t.trim().startsWith("+")) return null; // a full international number: the server works out its country
    const r = checkNational(t, c, { required });
    return r.ok ? null : r.message;
  };

  const openList = async () => {
    if (!List) { const m = await import("./CountryCodeList"); setList(() => m.CountryCodeList); }
    setOpen(true);
  };
  const pick = (c: CountryRow) => {
    setCountry(c); setOpen(false); picking.current = false; input.current?.focus();
    if (err) setErr(check(text, c));
    onPhoneChange?.(valueFor(text, c));
  };

  return (
    <div className={cx("relative", wrapClassName)}>
      <div ref={setRow} className="flex items-stretch">
        <button type="button" onMouseDown={() => { picking.current = true; }} onClick={() => (open ? (setOpen(false), picking.current = false) : void openList())} title={`${country.name} — change country code`} aria-haspopup="dialog" aria-expanded={open}
          className="inline-flex shrink-0 items-center gap-1 rounded-l-lg border border-r-0 border-line bg-zebra px-2 text-[13.5px] text-ink hover:bg-sel max-sm:text-[15px]">
          {country.flag && <span>{country.flag}</span>}<span className="tabular-nums">+{country.dialCode}</span><span className="text-[10px] text-ink-soft">▾</span>
        </button>
        <input ref={input} id={id} type="tel" inputMode="tel" autoComplete="tel-national" autoFocus={autoFocus} required={required} placeholder={placeholder ?? phonePlaceholder(country)}
          value={text} onKeyDown={onKeyDown} aria-invalid={err ? true : undefined}
          onChange={(e) => { setText(e.target.value); if (err) setErr(null); onPhoneChange?.(valueFor(e.target.value, country)); }}
          onBlur={(e: FocusEvent<HTMLInputElement>) => { if (!picking.current) setErr(check(e.target.value, country)); onPhoneBlur?.(valueFor(e.target.value, country)); }}
          className={cx("h-[38px] w-full min-w-0 rounded-r-lg border border-line bg-white px-3 text-[14px] text-ink placeholder:text-[#8a97ad] hover:border-[#b9c6d8] focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15 max-sm:h-12 max-sm:text-[16px]", err && "border-stop", className)} />
        {name && <input type="hidden" name={name} value={value} />}
      </div>
      {open && List && <List selected={country} home={home} anchor={row} onPick={pick} onClose={() => { setOpen(false); picking.current = false; }} />}
      {err && <p className="mt-1 text-[12.5px] text-stop">{err}</p>}
    </div>
  );
}
