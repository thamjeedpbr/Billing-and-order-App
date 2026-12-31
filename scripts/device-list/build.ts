/**
 * Makes src/data/repair-devices.json: the tablets, laptops, desktops and watches of Repairs › Repair prices ›
 * "Add devices from online" (the phones are src/data/repair-phones.json). Names only.
 *   pnpm tsx scripts/device-list/build.ts <cache folder>
 * Needs `gh` signed in. The cache folder keeps the folder names read from GitHub, so a second run is quick.
 * Sources: Google Play's supported devices; Apple's "identify your model" pages (apple.json beside this file);
 * linuxhw/DMI on GitHub, CC BY 4.0 (the folder names only: maker / family / model).
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import phones from "../../src/data/repair-phones.json";
import { PLAY_LIST_URL, readPlayList, seedPart, type DeviceKind } from "../../src/lib/repair-device-names";
import apple from "./apple.json";

const run = promisify(execFile), cache = process.argv[2] ?? "";
if (!cache) throw new Error("Give a cache folder");
mkdirSync(cache, { recursive: true });
const gh = async (path: string, jq: string) => (await run("gh", ["api", `repos/linuxhw/DMI/git/trees/${path}`, "--jq", jq], { maxBuffer: 1 << 28 })).stdout;

type Kind = Exclude<DeviceKind, "phone">;
type Rule = { maker: string; brand: string; laptop?: (n: string) => string | null; desktop?: (n: string) => string | null; tablet?: (n: string) => string | null };
const tidy = (v: string) => v.replace(/\s+/g, " ").trim();
const only = (re: RegExp, clean: (n: string) => string = (n) => n) => (n: string) => { const c = tidy(clean(n)); return re.test(c) ? c : null; };
/** "ThinkPad E14 Gen 2 20TA000NZA" → without the machine type at the end */
const noType = (n: string) => n.replace(/ Enter the machine.*$/i, "").replace(/ [A-Z]\d[A-Z0-9]{6,8}$/, "").replace(/ (Type )?(\d{2}[A-Z0-9]{2}|[0-9A-Z]{4}|\d{4,5}[A-Z0-9]*|\d{2}[A-Z0-9]{6,8})$/, "");
const hp = (n: string) => n.replace(/ ?\b(Notebook|Laptop|Desktop|Business|Mobile Workstation|Small Form Factor|Tower|Convertible|Microtower)? PC$/i, "").replace(/ \d\d(\.\d)? ?-?inch/i, "").replace(/x{2,}$/i, "").replace(/ (Mobile Workstation|Notebook)$/i, "").replace(/ by Laptop/i, " Laptop").replace(/ by HP/i, "").replace(/ by (?=\d\dL)/, " ").replace(/ (Gaming )?Desktop(?= [A-Z]{2}\d)/, "");
const asus = (n: string) => n.replace(/^ASUS /, "").replace(/^VivoBook_ASUS ?Laptop |^VivoBook[ _]?\d* ?_?ASUS ?Laptop |^ASUSLaptop /i, "VivoBook ").replace(/_(?:ASUSLaptop|Flip)?/, (m) => (m === "_" ? "\n" : " ")).split("\n")[0]!.replace(/^Vivobook/i, "Vivobook").replace(/^Zenbook/i, "Zenbook").replace(/^EXPERTBOOK/i, "ExpertBook");
const toshiba = (n: string) => n.replace(/^PORTEGE/i, "Portege").replace(/^QOSMIO/i, "Qosmio").replace(/^TECRA/i, "Tecra").replace(/^(\S+ (?:Pro )?[A-Z]+\d+[A-Za-z]*)(-[A-Z])?-[A-Z0-9]{2,}$/, "$1$2");
const RULES: Rule[] = [
  { maker: "Acer", brand: "Acer", laptop: only(/^(Aspire|Swift|Nitro|Predator|TravelMate|Extensa|Spin|ConceptD|Enduro) [A-Z0-9]/), desktop: only(/^(Aspire|Veriton|Nitro|Predator) [A-Z0-9]/) },
  { maker: "Alienware", brand: "Alienware", laptop: only(/^([mx]?\d\d|M\d\dx|Area-51m)( |$|R)/i) },
  { maker: "ASUSTek Computer", brand: "ASUS", laptop: only(/^((VivoBook|Vivobook|Zenbook|ROG|TUF|ExpertBook|ProArt)\b.*\d|[A-Z]{1,2}\d{3,4}[A-Z]{1,3}$)/, asus), desktop: only(/^(ROG (?!CROSSHAIR|MAXIMUS|RAMPAGE|STRIX [A-Z]\d{3}[- E]|ZENITH)(Strix G\d\d|G\d\d)|Vivo ?AIO|Zen ?AIO|MINIPC PN)/i, asus) },
  { maker: "Dell", brand: "Dell", laptop: only(/^(Inspiron|Latitude|Precision|Vostro|XPS|Studio|G\d) .*\d/), desktop: only(/^(OptiPlex|Inspiron|Vostro|Precision|XPS) .*\d/) },
  { maker: "Fujitsu", brand: "Fujitsu", laptop: only(/^LIFEBOOK [A-Z]{1,2}\d+/), desktop: only(/^(ESPRIMO|CELSIUS) [A-Z]\d+/) },
  { maker: "Gigabyte Technology", brand: "Gigabyte", laptop: only(/^(AERO \d\d|AORUS \d\d|G[567] |A[57] |Sabre )/) },
  { maker: "Hewlett-Packard", brand: "HP", laptop: only(/^((EliteBook|ProBook|ZBook|Pavilion|ENVY|Spectre|OMEN|Victus|Stream|Laptop|Compaq|Presario) .*\d|2[45]\d G\d+|2[45]\dR G\d+)/i, hp), desktop: only(/^((EliteDesk|ProDesk|ProOne|EliteOne|OMEN|Pavilion|ENVY|Victus|Compaq) .*\d|All-in-One \d|Z\d{3} |Z2 |2[0-9]0 G\d)/i, hp) },
  { maker: "HUAWEI", brand: "Huawei", laptop: only(/^MateBook/) },
  { maker: "Lenovo", brand: "Lenovo", laptop: only(/^((ThinkPad|IdeaPad|ThinkBook|Legion|LOQ|Yoga|Flex) (?!\d{2}[A-Z0-9]{5,})\S|[VGBZE]\d{2,3}(-\d\d)?[A-Za-z]*( |$))/, noType), desktop: only(/^(ThinkCentre|IdeaCentre|ThinkStation|Legion) (?!\d{2}[A-Z0-9]{5,})\S/, noType) },
  { maker: "LG Electronics", brand: "LG", laptop: only(/^gram /, (n) => n.replace(/^(\d\d(?:Z|T|U)D?\d{2,3}[A-Z]?).*$/, "gram $1")) },
  { maker: "MSI", brand: "MSI", laptop: only(/^(GE|GF|GL|GP|GS|GT|GV|CX|CR|WS|PS|PE)\d\d|^(Katana|Sword|Cyborg|Thin|Pulse|Crosshair|Vector|Raider|Stealth|Titan|Modern|Prestige|Summit|Creator|Bravo|Alpha|Delta|Venture) ?\S*\d/, (n) => n.replace(/\\.*$/, "")) },
  { maker: "Razer", brand: "Razer", laptop: only(/^Blade/, (n) => n.replace(/ - RZ.*$/, "")) },
  { maker: "Samsung Electronics", brand: "Samsung", laptop: only(/^(\d{3}[A-Z]\d[A-Z]|[RN]\d{3}|NP\S+)$/, (n) => n.split("-")[0]!) },
  { maker: "Sony", brand: "Sony", laptop: only(/^VAIO /, (n) => n.replace(/^(SV[A-Z]\d\d|VPC[A-Z]{1,2}|VGN-[A-Z]{2}).*$/, "VAIO $1")) },
  { maker: "Timi", brand: "Xiaomi", laptop: only(/^((Mi|Redmi|Xiaomi) .*(Book|Laptop|Notebook)|RedmiBook)/) },
  { maker: "Toshiba", brand: "Toshiba", laptop: only(/^(Satellite|Portege|Tecra|Qosmio) (Pro )?[A-Z]+\d/, toshiba) },
  { maker: "Dynabook", brand: "Dynabook", laptop: only(/^(Satellite|Portege|Tecra) (Pro )?[A-Z]+\d/, toshiba) },
  { maker: "Microsoft", brand: "Microsoft", laptop: only(/^Surface (Laptop|Book)/), tablet: only(/^Surface( RT)?( \d| Pro| Go|$)/) },
];
/** The kinds of the source, and what each counts as here. */
const FOLDERS: Array<[string, "laptop" | "desktop" | "tablet"]> = [["Notebook", "laptop"], ["Convertible", "laptop"], ["Tablet", "laptop"], ["Tablet", "tablet"], ["Notebook", "tablet"], ["Desktop", "desktop"], ["All In One", "desktop"], ["Mini Pc", "desktop"]];

const found: Record<Kind, Map<string, Map<string, string>>> = { tablet: new Map(), laptop: new Map(), desktop: new Map(), watch: new Map() };
const put = (kind: Kind, brand: string, name: string) => {
  const b = found[kind].get(brand) ?? found[kind].set(brand, new Map()).get(brand)!, k = seedPart(name);
  if (k && name.length <= 60 && /^[\x20-\x7e]+$/.test(name) && !b.has(k)) b.set(k, name);
};

async function dmi() {
  const root = Object.fromEntries((await gh("HEAD", '.tree[]|select(.type=="tree")|"\\(.path)\\t\\(.sha)"')).trim().split("\n").map((l) => l.split("\t") as [string, string]));
  const jobs: Array<{ file: string; sha: string }> = [];
  for (const folder of new Set(FOLDERS.map((f) => f[0]))) {
    const makers = Object.fromEntries((await gh(root[folder]!, '.tree[]|select(.type=="tree")|"\\(.path)\\t\\(.sha)"')).trim().split("\n").map((l) => l.split("\t") as [string, string]));
    for (const r of RULES) if (makers[r.maker]) jobs.push({ file: fileOf(folder, r.maker), sha: makers[r.maker]! });
  }
  const todo = jobs.filter((j) => !existsSync(j.file));
  await Promise.all(Array.from({ length: 6 }, async () => { for (let j = todo.pop(); j; j = todo.pop()) writeFileSync(j.file, await gh(`${j.sha}?recursive=1`, '.tree[]|select(.type=="tree")|.path')); }));
  for (const [folder, kind] of FOLDERS) for (const r of RULES) {
    const clean = r[kind], file = fileOf(folder, r.maker);
    if (!clean || !existsSync(file)) continue;
    for (const path of readFileSync(file, "utf8").split("\n")) {
      const parts = path.split("/"); if (parts.length !== 2) continue;
      const name = clean(parts[1]!); if (name) put(kind, r.brand, name);
    }
  }
}
const fileOf = (folder: string, maker: string) => join(cache, `${folder.replace(/ /g, "")}--${maker.replace(/ /g, "_")}.txt`);

async function main() {
  for (const kind of ["tablet", "laptop", "desktop", "watch"] as const) for (const n of apple[kind]) put(kind, "Apple", n);
  const play = readPlayList(new TextDecoder("utf-16le").decode(await (await fetch(PLAY_LIST_URL, { signal: AbortSignal.timeout(60_000) })).arrayBuffer()));
  for (const d of play.values()) if (d.kind !== "phone" && d.brand !== "Lava") put(d.kind, d.brand, d.name);
  await dmi();
  for (const [k, n] of found.tablet.get("Acer")!) if (/^ACTAB|^ATAB|\(/.test(n)) found.tablet.get("Acer")!.delete(k);
  // "Galaxy Tab S9 5G" beside "Galaxy Tab S9": the same tablet for a repair
  for (const names of found.tablet.values()) for (const [k, n] of names) {
    const base = n.replace(/ (5G|4G|LTE|4G LTE|WIFI|Wi-?Fi|PRC|REL|Rel)$/, ""); if (base !== n && names.has(seedPart(base))) names.delete(k);
  }
  const order = new Intl.Collator("en", { numeric: true }).compare;
  const kinds = Object.fromEntries(Object.entries(found).map(([kind, brands]) => [kind, [...brands].filter(([, m]) => m.size).sort(([a], [b]) => order(a, b)).map(([name, m]) => ({ name, models: [...m.values()].sort(order) }))]));
  const upTo = new Date().toISOString().slice(0, 10);
  const head = { from: `Tablets and watches: Google Play supported devices, ${upTo}. Apple: ${apple.from}. Laptops and desktops: github.com/linuxhw/DMI by linux-hardware.org, CC BY 4.0, names shortened.`, upTo };
  const lines = Object.entries(kinds).map(([k, bs]) => `    ${JSON.stringify(k)}: [\n${bs.map((b) => `      ${JSON.stringify(b)}`).join(",\n")}\n    ]`).join(",\n");
  writeFileSync("src/data/repair-devices.json", `{\n  "from": ${JSON.stringify(head.from)},\n  "upTo": "${upTo}",\n  "kinds": {\n${lines}\n  },\n  "playSeen": ${JSON.stringify([...play.keys()].sort().join(""))}\n}\n`);
  for (const [k, bs] of Object.entries(kinds)) console.log(k, bs.reduce((n, b) => n + b.models.length, 0), bs.map((b) => `${b.name} ${b.models.length}`).join(", "));
  console.log("phones", phones.brands.reduce((n, b) => n + b.models.length, 0), "names of Google's list looked at", play.size);
}
void main();
