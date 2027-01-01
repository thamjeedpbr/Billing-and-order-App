# 34 — Adding a new print template

How to add a built-in print template (an invoice, bill or other document layout) to the app. The design behind it is
in docs/33. Built-in templates are React components; a company then picks one per document in Settings › Print
templates and changes its header, headings, footer, colour and so on without code.

## What to give Claude

Say "add a new print template" and give:

1. **The design** — a photo, PDF, screenshot or sample invoice. Mark anything that must match exactly.
2. **Paper** — A4, or thermal 80 / 58 mm. Thermal: only `#000` and `#fff` (a thermal head prints grey as dots); check 58 mm with Print darkness on Dark.
3. **Country** — if it is for one country (Saudi Arabia, UAE, India, …), and any rules it must follow (e.g. "buyer's VAT no. always shown", "QR always on").
4. **Documents** — which ones it prints: sales invoice, POS bill, credit note, quotation, sales order, delivery note, purchase order / GRN, purchase return.
5. **Name** — how it shows in the Library (e.g. "Qatar · bilingual"), and whether it should be the **default** for that country.

Anything the company may want to change itself (logo, address lines, terms, bank details, colour, headings, labels)
does not need to be in the design as fixed text — it comes from the template settings.

## Steps (for Claude)

1. **Read** docs/33 §2–§5 and an existing template close to the design: `src/components/print/templates/a4-standard.tsx`
   (simplest A4), `a4-saudi.tsx` (own boxed layout, bilingual), `a4-india.tsx` (GST columns), `t80-standard.tsx` /
   `t80-saudi.tsx` (thermal).
2. **Make the component** `src/components/print/templates/<paper>-<name>.tsx`, e.g. `a4-qatar.tsx`:
   - Signature: `export function A4Qatar(p: TemplateProps)`; `const { doc, s } = p;` `const f = printFormat(doc.locale, s.dateFormat);`
   - A4: wrap in `<A4Sheet {...p} extraCss={CSS}>` (`./page`). Thermal: `<ThermalSheet s={s} autoClose={p.autoClose}>` (`blocks/thermal`).
   - Reuse the blocks where they fit (`blocks/a4.tsx`: `DocHeader`, `SellerBlock`, `PartyBlock`, `ItemsTable`,
     `TotalsBlock`, `WordsBlock`, `QrBlock`, `HsnSummary`, `SignOff`; `blocks/thermal.tsx`: `ThermalLines`,
     `ThermalPayments`, `ThermalQr`). Draw your own parts only where the design differs (as `a4-saudi.tsx` does).
   - Use the data only from `doc` (PrintDoc, `lib/print/doc.ts`) and the choices only from `s` (TemplateSettings,
     `lib/print/settings.ts`): `heading(doc, s)`, `label(s, key, fallback)`, `numberLabelOf(doc.kind)`, `qrOf(doc, s)`,
     `wordsOf(doc, s)`, `sellerNames(doc, s)` (`blocks/common.ts`). No sums in the template — totals come ready in
     `doc.totals`. No hard-coded currency, tax word ("GST", "VAT"), date format or time zone.
   - Arabic text: class `ar` (right-to-left font). Arabic labels: the `AR` map in `blocks/common.ts` (add new ones there).
   - **Sections (drag and drop):** build the page as `<Sections s={s} order={MY_SECTIONS} required={…} parts={{ header: …, party: …, items: …, … }} />` (`blocks/a4.tsx`). Export `MY_SECTIONS` with the keys from `SECTION_KEYS` (`lib/print/settings.ts`) in the template's own order, and the ones the country needs as `MY_REQUIRED`. Each part brings its own spacing (`mt-*`, a leading `<hr />` on thermal) so it still looks right when moved. Use `TermsBlock`, `SignatureBlock`, `FooterBlock` (A4) / `ThermalFooter` (thermal) so the company's footer HTML works.
   - **Bottom of an A4 bill:** spread `...bottomParts(b, totals?)` into `parts` and put `...BOTTOM_SECTIONS` in `MY_SECTIONS`, with `defaults: { layout: BOTTOM_LAYOUT }` in the registry, so words, tax summary, payments, notes and the totals box are separate sections arranged like the others.
   - **Single fields:** wrap each optional line in `<F s={s} k="party.phone">…</F>` (`blocks/a4.tsx`; thermal rows: `TRow`), keys from `FIELD_LABEL` (`lib/print/settings.ts`, add new ones there). Pass `need` when the country needs the field. Rows of `metaRows` / `totalRows` already carry their keys (`MetaLabel`, `RowLabel`).
   - **Header:** `SellerBlock` already handles logo, letterhead and the company's HTML. If you draw your own header, check `wideHeader(doc, s)` / `s.header.mode === "html"` and show `<HtmlBlock which="header">` (thermal: `<ThermalHtml>`).
   - **Items table:** `ItemsTable` follows the company's column order. A table of your own: describe the columns as `Col[]` and draw them with `<ColumnTable>`, so dragging columns works there too (as `a4-saudi.tsx` does).
   - **Colours:** use `var(--accent)`, `var(--ink)`, `var(--muted)`, `var(--line)`, `var(--line-soft)` and `var(--head)`, never fixed greys, so the company's Style colours apply.
   - Keep: the QR at the bottom; `doc.flags.noPrices` (delivery note) — the A4 blocks already handle it; the
     cancelled / draft stamp (`A4Sheet` adds it).
3. **Register it** in `src/components/print/templates/index.ts` → `TEMPLATES`:
   ```ts
   "a4.qatar": {
     name: "Qatar · bilingual", description: "One line for the Library card.", paper: "a4", country: "QA",
     kinds: COMMERCIAL_KINDS,            // or the list it supports
     defaults: { style: { language: "bilingual" } },   // its own defaults over BASE_SETTINGS
     locks: [{ key: "party.showTaxNo", value: true, reason: "Why the law needs it" }],
     sections: A4_QATAR_SECTIONS, required: A4_QATAR_REQUIRED,   // Layout: what can be dragged / hidden
     Component: A4Qatar,
   },
   ```
   The key is `<paper>.<name>` and never changes once used (companies' choices and saved copies point at it).
   A new country code also goes in `TemplateDef.country`.
4. **Default for a country** (only if asked): add it to `countryPack()` in the same file. Businesses that never chose
   a template print with it at once; businesses that chose one keep theirs.
5. **Settings screen**: nothing to do — the Library, Documents table and editor list every entry of `TEMPLATES`.
   A new kind of setting (a new switch) goes in `templateSettingsSchema` + `BASE_SETTINGS` (`lib/print/settings.ts`)
   and a field in `components/print/settings/TemplateEditor.tsx`.
6. **Tests** (`tests/print-templates.test.ts`): the loop "every built-in renders every kind it supports" already
   renders the new template for every kind in IN, SA and AE. Add one test for what is special about it (its heading,
   its fixed fields, its locks).
7. **Check**: `NODE_OPTIONS=--max-old-space-size=12288 pnpm typecheck`, `pnpm exec vitest run tests/print-templates.test.ts`,
   then in the browser `/print/doc/sale/<id>?template=a4.qatar` (and `?paper=thermal` for a thermal one) on a real
   bill. Compare it with the design given.
8. **Docs**: add a row to the library table in docs/33 §2, a line to docs/17, and a line to the list below.

## Templates added after docs/33

| Key | Paper | Country | Added | Notes |
|---|---|---|---|---|
| `t80.market-india` | thermal | IN | 2026-12-07 | Supermarket receipt (from a Kerala hypermarket bill); GST table by rate from `PrintDoc.rateSummary`; price column named by Labels › Rate, "MRP" by default |
| `t80.market-saudi` | thermal | SA | 2026-12-07 | Same layout, bilingual, VAT / CR no., ZATCA QR locked on |
| `t80.market-uae` | thermal | AE | 2026-12-07 | Same layout, bilingual, TRN locked on |
| `a4.saudi-grid` | A4 | SA | 2026-12-15 | Plain ruled e-invoice (from the IKKXA POS ZATCA invoice), bilingual; `PrintDoc.zatcaUuid` once ZATCA has the bill; not a country default |
| `a4.saudi-grid-ar` | A4 | SA | 2026-12-15 | Same layout in Arabic alone, right to left; language locked |
| `t80.saudi-top` | thermal | SA | 2026-12-17 | `t80.saudi` with the heading on one line at the top (EN - AR) and VAT / CR no. as "VAT NO - … - الرقم الضريبي" lines under the address (from a Hafr Al Batin shop bill); same component (`T80SaudiTop`); not a country default |
