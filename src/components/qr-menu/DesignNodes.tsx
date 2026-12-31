import { createElement, Fragment, type CSSProperties, type ReactNode } from "react";
import type { DesignNode } from "@/lib/qr-menu/design";

/**
 * Draws the cleaned tree of a design (lib/qr-menu/design.ts) with React, so nothing pasted is ever read as HTML by a
 * browser. `{{name}}` in a text becomes `fill.name`.
 */
const CAMEL: Record<string, string> = { class: "className", viewbox: "viewBox", preserveaspectratio: "preserveAspectRatio", gradientunits: "gradientUnits", gradienttransform: "gradientTransform", spreadmethod: "spreadMethod" };
const attrName = (a: string) => CAMEL[a] ?? (a.startsWith("aria-") || a.startsWith("data-") ? a : a.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()));

/** "color:red;--x:1px" → React's style object. The text is already clean, so splitting outside brackets and quotes is enough. */
function styleOf(css: string): CSSProperties {
  const out: Record<string, string> = {};
  for (const d of css.match(/(?:"[^"]*"|'[^']*'|\([^()]*(?:\([^()]*\)[^()]*)*\)|[^;"'(])+/g) ?? []) {
    const i = d.indexOf(":"), prop = d.slice(0, i).trim();
    if (i > 0) out[prop.startsWith("--") ? prop : prop.replace(/^-ms-/, "ms-").replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = d.slice(i + 1).trim();
  }
  return out as CSSProperties;
}

export function DesignNodes({ nodes, fill, onGo }: { nodes: DesignNode[]; fill: Record<string, ReactNode>; onGo?: (category: string) => void }): ReactNode {
  return nodes.map((n, i) => {
    if (typeof n === "string") return <Fragment key={i}>{n.split(/(\{\{\w+\}\})/).map((t, j) => <Fragment key={j}>{/^\{\{\w+\}\}$/.test(t) ? fill[t.slice(2, -2)] ?? null : t}</Fragment>)}</Fragment>;
    const [tag, attrs, kids] = n;
    const props: Record<string, unknown> = { key: i };
    for (const [k, v] of Object.entries(attrs)) props[attrName(k)] = k === "style" ? styleOf(v) : v;
    if (tag === "button") { props.type = "button"; const go = attrs["data-go"]; if (go) props.onClick = () => onGo?.(go); }
    if (tag === "img") { props.loading = "lazy"; props.alt ??= ""; }
    return createElement(tag, props, ...(kids.length ? [<DesignNodes key="k" nodes={kids} fill={fill} onGo={onGo} />] : []));
  });
}
