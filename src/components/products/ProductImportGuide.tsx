import { Badge } from "@/components/ui";
import { IMPORT_ALIASES, IMPORT_COLUMNS, IMPORT_COLUMN_DOCS, IMPORT_COLUMN_LABEL } from "@/lib/product-import-shape";

const H = "mb-1 mt-4 text-[13px] font-semibold text-ink first:mt-0";

/** Products › Import: the field guide — what every column means, whether it is required, and the import rules. */
export function ProductImportGuide({ open }: { open: boolean }) {
  return (
    <details open={open} className="gbox mb-3 text-[12.5px] text-ink-soft">
      <summary className="cursor-pointer text-[14px] font-semibold text-ink">How to fill the file — column guide</summary>
      <div className="mt-3">
        <h3 className={H}>How it works</h3>
        <ol className="list-decimal space-y-0.5 pl-5">
          <li><b>Download the sample CSV</b> and fill one row per product (Excel or Google Sheets → save / download as CSV). Comma, semicolon or tab separated all work.</li>
          <li><b>Upload or paste</b> the file. The first line must be the column headers.</li>
          <li><b>Match columns</b> — headers like the ones below are matched for you; check each one or set it to <i>skip</i>.</li>
          <li><b>Check</b> — every row is tested and marked <Badge tone="green">new</Badge> <Badge tone="blue">update</Badge> or <Badge tone="red">problem</Badge> with the reason. Nothing is saved yet.</li>
          <li><b>Import</b> — the good rows are saved together; rows with problems are skipped. Download them, fix and import again.</li>
        </ol>

        <h3 className={H}>Columns</h3>
        <p className="mb-1.5">Only <b>name</b> and <b>unit</b> are required. Leave any other column out, or leave its cell blank.</p>
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="dt text-[12px]">
            <thead><tr><th>Column</th><th>Required</th><th>What it is for</th><th>How to fill it</th><th>Example</th><th>If left blank</th><th>When updating</th></tr></thead>
            <tbody>{IMPORT_COLUMNS.map((c) => {
              const d = IMPORT_COLUMN_DOCS[c];
              const also = IMPORT_ALIASES[c].filter((a) => a !== c);
              return (
                <tr key={c} className="align-top">
                  <td className="whitespace-nowrap"><code className="font-mono font-semibold text-ink">{c}</code><div className="text-[11px]">{IMPORT_COLUMN_LABEL[c].replace(" *", "")}</div>{also.length > 0 && <div className="mt-0.5 max-w-[150px] whitespace-normal text-[11px]">also: {also.join(", ")}</div>}</td>
                  <td>{d.required === "yes" ? <Badge tone="red">Required</Badge> : <Badge>Optional</Badge>}</td>
                  <td className="min-w-[180px]">{d.what}</td>
                  <td className="min-w-[200px]">{d.format}</td>
                  <td className="whitespace-nowrap font-mono">{d.example}</td>
                  <td className="min-w-[140px]">{d.blank}</td>
                  <td className="min-w-[140px]">{d.update}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>

        <h3 className={H}>Options on the page</h3>
        <ul className="list-disc space-y-0.5 pl-5">
          <li><b>Update existing products by SKU</b> — a row whose SKU already belongs to a product updates that product instead of being a problem. Only the cells you fill change; blank cells keep what is there. Unit and name are not needed on these rows. Needs the <i>update products</i> permission.</li>
          <li><b>Create missing categories and brands</b> — a category or brand name that doesn&apos;t exist yet is created (once, even if many rows use it) instead of being a problem.</li>
          <li><b>Opening stock at</b> — shown when the file has an <code>opening_qty</code> column. Pick the shop / location where that stock is. All opening quantities go in as one opening-stock entry (Inventory › Opening stock). Needs the <i>add opening stock</i> permission.</li>
        </ul>

        <h3 className={H}>Rules and limits</h3>
        <ul className="list-disc space-y-0.5 pl-5">
          <li>One row = one product. Products with variants (size, colour) or combos are added from <i>Products › New</i>.</li>
          <li>Up to <b>2,000 rows</b> per import, and up to 500 characters in a cell. Split bigger files.</li>
          <li>Units and taxes are never created by the import — add them first under <i>Products › Units</i> and <i>Settings › Taxes</i>. Names match without caring about capital letters.</li>
          <li>Purchase price is <b>before tax</b>; selling price is <b>with tax</b>. The other two prices and the profit % are worked out from the product&apos;s tax.</li>
          <li>SKU and barcode can&apos;t repeat: a repeat inside the file is a problem on the later row; one already used in the shop is a problem unless you are updating that same product.</li>
          <li>To keep barcodes like <code>0012345</code> intact, set the column to <i>Text</i> in Excel before typing them.</li>
          <li>To import, you need permission to import and to create products.</li>
        </ul>

        <h3 className={H}>Common problems and how to fix them</h3>
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="dt text-[12px]"><thead><tr><th>Message</th><th>Fix</th></tr></thead><tbody>
            {[
              ["Name is missing / Unit is missing", "Fill the cell, or check that the column is matched (not skip) in step 2."],
              ["Unit \"…\" not found", "Use a unit name or short name from Products › Units, or add the unit there first."],
              ["Category / Brand \"…\" not found", "Fix the spelling, add it first, or tick Create missing categories and brands."],
              ["Tax \"…\" not found", "Use the exact tax name from Settings › Taxes (e.g. GST 5%), or none."],
              ["SKU … is already used by another product", "Give a new SKU, leave it blank for an automatic one, or tick Update existing products by SKU."],
              ["Barcode … is already used by another product", "Each barcode belongs to one product — use another one or leave it blank."],
              ["SKU / Barcode … is also on row N", "The same code is on two rows of the file — keep one."],
              ["… is not a number / can't be negative", "Prices and quantities must be plain numbers, 0 or more (no text like \"Rs\" after the number)."],
              ["Track stock must be yes or no", "Write yes or no."],
              ["Pick the location for opening stock", "Choose the location next to Opening stock at."],
              ["Opening qty on a product that does not track stock", "Clear the opening qty, or set track stock to yes."],
            ].map(([m, f]) => <tr key={m} className="align-top"><td className="text-red-700">{m}</td><td>{f}</td></tr>)}
          </tbody></table>
        </div>
      </div>
    </details>
  );
}
