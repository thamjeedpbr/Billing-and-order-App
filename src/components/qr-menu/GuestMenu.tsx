"use client";
import "./guest.css";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { colorVars, priceFrom, type GuestMenuData, type MenuItem, type MenuSlide } from "@/lib/qr-menu/rules";
import { DesignNodes } from "./DesignNodes";
import { price, SPECIAL, Stepper } from "./GuestOrder";
import { useCart, type Cart } from "./useCart";

/**
 * docs/41 §3 — the menu a guest sees. The public page (`page`) and the preview on the staff screens are this same
 * component. A product with choices (Half, Full) has Select, which opens them from the bottom; the others have Add.
 * The preview fills a cart of its own that goes nowhere. `cart` null = nothing can be ordered here now.
 */
export function GuestMenu({ menu, table, page = false, cart: given, onCart, account, bottom, prices, children }: { menu: GuestMenuData; table: string | null; page?: boolean; cart?: Cart | null; onCart?: () => void; /** signing in, or the signed-in guest's page */ account?: { name: string | null; onOpen: () => void } | null; /** above the cart button */ bottom?: ReactNode; /** opened from a link with a price group: that one or the normal prices */ prices?: { useGroup: boolean; onChange: (useGroup: boolean) => void }; /** page foot */ children?: ReactNode }) {
  const own = useCart(menu), cart = given !== undefined ? given : menu.ordering ? own : null;
  const [find, setFind] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [read, setCat] = useState<number | null>(null);
  const cat = menu.categories.some((c) => c.id === read) ? read : menu.categories[0]?.id ?? null; // the first until another is reached
  const root = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null);
  /** a tapped category stays marked (a short last one can't reach the top) until the guest scrolls again */
  const tapped = useRef(false);
  const vars = colorVars(menu.colors) as CSSProperties;

  const term = find.trim().toLowerCase();
  const items = useMemo(() => (term ? menu.items.filter((i) => `${i.name} ${i.description} ${i.choices.map((c) => c.name).join(" ")}`.toLowerCase().includes(term)) : menu.items), [menu.items, term]);
  const picked = menu.items.find((i) => i.id === open);

  // the category being read is marked in the bar, and the bar keeps it in view
  const scrolls = () => { tapped.current = false; };
  const mark = () => {
    const box = scroller.current; if (!box || tapped.current) return;
    const top = box.getBoundingClientRect().top + 90, heads = [...box.querySelectorAll<HTMLElement>("[data-cat]")];
    let on = heads[0];
    for (const h of heads) if (h.getBoundingClientRect().top <= top) on = h;
    if (on && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) on = heads[heads.length - 1];
    if (on) setCat(Number(on.dataset.cat));
  };
  useEffect(() => {
    const el = bar.current?.querySelector<HTMLElement>(".is-on"), b = bar.current;
    if (el && b) b.scrollTo({ left: el.offsetLeft - (b.clientWidth - el.clientWidth) / 2, behavior: "smooth" });
  }, [cat]);

  const scrollTo = (selector: string) => {
    const box = scroller.current, el = box?.querySelector<HTMLElement>(selector); if (!box || !el) return;
    tapped.current = true;
    box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 2, behavior: "smooth" });
  };
  const goCategory = (id: number) => { setFind(""); setCat(id); requestAnimationFrame(() => scrollTo(`[data-cat="${id}"]`)); };
  const goName = (name: string) => { const c = menu.categories.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase()); if (c) goCategory(c.id); };
  const goLink = (l: MenuSlide["link"]) => {
    if (!l) return;
    if (l.type === "category") return goCategory(l.id);
    setFind("");
    requestAnimationFrame(() => scrollTo(`[data-in="list"] [data-item="${l.id}"]`));
    if ((menu.items.find((i) => i.id === l.id)?.choices.length ?? 0) > 1) setOpen(l.id);
  };

  const card = (i: MenuItem) => <ItemCard key={i.id} item={i} menu={menu} cart={cart} onSelect={() => setOpen(i.id)} />;
  const grid = (list: MenuItem[], where: string) => <div className={`qm-grid${menu.look === "list" ? " is-list" : ""}`} data-in={where}>{list.map(card)}</div>;
  const section = (key: string): ReactNode => {
    if (key.startsWith("block:")) {
      const b = menu.design?.blocks.find((x) => x.id === key.slice(6));
      return b && <div key={key} className={`qm-block qm-block-${b.id}`}><DesignNodes nodes={b.nodes} onGo={goName} fill={{ shop: menu.shop, table: table ?? menu.shop }} /></div>;
    }
    switch (key) {
      case "slider": return <Slider key={key} slides={menu.slides.filter((s) => s.kind === "slide")} onOpen={goLink} />;
      case "banner": { const b = menu.slides.find((s) => s.kind === "banner"); return b && <BannerView key={key} b={b} onOpen={goLink} />; }
      case "note": return menu.note ? <p key={key} className="qm-note">{menu.note}</p> : null;
      case "search": return <input key={key} type="search" className="qm-search" placeholder="Search the menu" aria-label="Search the menu" value={find} onChange={(e) => setFind(e.target.value)} />;
      case "popular": { const l = menu.items.filter((i) => i.popular); return l.length && !term ? <section key={key}><h2 className="qm-title">Popular</h2>{grid(l, "popular")}</section> : null; }
      case "items": return (
        <div key={key}>
          {menu.categories.map((c) => { const l = items.filter((i) => i.categoryId === c.id); return l.length ? <section key={c.id}><h2 className="qm-title" data-cat={c.id}>{c.name}</h2>{grid(l, "list")}</section> : null; })}
          {!items.length && <p className="qm-empty">{menu.items.length ? "Nothing found. Try another word." : "The menu is being prepared."}</p>}
        </div>);
      default: return null;
    }
  };
  const cats = menu.categories.length > 1 && (
    <nav ref={bar} className={`qm-cats${menu.bar === "bottom" ? " is-bottom" : ""}`} aria-label="Categories">
      {menu.categories.map((c) => <button key={c.id} type="button" className={`qm-cat${c.id === cat ? " is-on" : ""}`} aria-current={c.id === cat || undefined} onClick={() => goCategory(c.id)}>{c.name}</button>)}
    </nav>);

  const choose = (bottom: boolean) => menu.group && prices && (
    <div className={`qm-prices${bottom ? " is-bottom" : ""}`} role="group" aria-label="Prices">
      {[true, false].map((g) => <button key={String(g)} type="button" aria-pressed={prices.useGroup === g} className={prices.useGroup === g ? "is-on" : undefined} onClick={() => prices.onChange(g)}>{g ? menu.group : "Normal price"}</button>)}
    </div>);

  return (
    <div ref={root} className={`qm-root${page ? " is-page" : ""}`}>
      {/* cleaned on the server and written out again from its parts (lib/qr-menu/design.ts): never the pasted text */}
      {menu.design?.css && <style dangerouslySetInnerHTML={{ __html: menu.design.css }} />}
      <div className="qm qm-menu" style={vars}>
        <header className="qm-header">
          <div className="qm-headtext"><h1 className="qm-shop">{menu.shop}</h1>{menu.tagline && <span className="qm-tagline">{menu.tagline}</span>}</div>
          {table && <span className="qm-table">{table}</span>}
          {account && <button type="button" className="qm-me" aria-label={account.name ? `Your account and orders, ${account.name}` : undefined} onClick={account.onOpen}>{account.name ? <span aria-hidden="true">{[...account.name][0]!.toUpperCase()}</span> : "Sign in"}</button>}
        </header>
        {choose(false)}
        {menu.bar === "top" && cats}
        <main ref={scroller} className="qm-scroll" onScroll={mark} onWheel={scrolls} onTouchMove={scrolls} onPointerDown={scrolls} onKeyDown={scrolls}><div className="qm-inner">{menu.sections.map((s) => section(s.key))}{children && <div className="qm-foot">{children}</div>}</div></main>
        {(bottom || (cart && cart.count > 0)) && <div className={`qm-bottom${menu.bar === "bottom" && (cats || (menu.group && prices)) ? "" : " is-last"}`}>{bottom}
          {cart && cart.count > 0 && <button type="button" className="qm-cart" onClick={onCart}><span>{cart.count} item{cart.count === 1 ? "" : "s"} · {price(menu.sym, cart.total.toString())}</span><b>View order</b></button>}</div>}
        {menu.bar === "bottom" && <>{choose(true)}{cats}</>}
      </div>
      {picked && (
        <Sheet vars={vars} label={picked.name} onClose={() => setOpen(null)}>
          <h2>{picked.name}</h2>
          {picked.description && <p>{picked.description}</p>}
          <ul className="qm-choices">
            {picked.choices.map((c) => <li key={c.id} className={c.soldOut ? "is-soldout" : undefined}><b>{c.name}{c.special && !c.soldOut && <em className="qm-special">{SPECIAL}</em>}</b><span>{c.soldOut ? "Sold out" : price(menu.sym, c.price)}</span>{cart && !c.soldOut && <AddOrCount cart={cart} id={c.id} name={`${picked.name} ${c.name}`} />}</li>)}
          </ul>
          <button type="button" className="qm-big" onClick={() => setOpen(null)}>Done</button>
        </Sheet>
      )}
    </div>
  );
}

/** A sheet from the bottom, over the menu: outside `.qm-menu`, so a design's CSS never reaches it. */
export function Sheet({ vars, label, onClose, children }: { vars: CSSProperties; label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("keydown", key); before?.focus({ preventScroll: true }); };
  }, []);
  return (
    <div className="qm" style={vars}>
      <button type="button" className="qm-shade" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <div ref={box} className="qm-sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} style={{ outline: "none" }}>
        <button type="button" className="qm-close" aria-label="Close" onClick={onClose}>×</button>
        {children}
      </div>
    </div>
  );
}

const Dish = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11h18a9 9 0 0 1-18 0zM8 7c0-2 2-2 2-4M13 7c0-2 2-2 2-4" /></svg>;
/** The picture over the drawing: a picture that can't load leaves the drawing. */
function Photo({ src }: { src: string | null }) {
  const [bad, setBad] = useState<string | null>(null);
  // eslint-disable-next-line @next/next/no-img-element -- a shop's own picture, any host
  return <span className="qm-photo"><Dish />{src && bad !== src && <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBad(src)} />}</span>;
}

/** Add, and once added minus, number, plus. */
function AddOrCount({ cart, id, name }: { cart: Cart; id: number; name: string }) {
  const n = cart.qtyOf(id);
  return n ? <Stepper qty={n} name={name} onChange={(q) => cart.set(id, q)} /> : <button type="button" className="qm-add" onClick={() => cart.set(id, 1)} aria-label={`Add ${name}`}>Add</button>;
}

function ItemCard({ item, menu, cart, onSelect }: { item: MenuItem; menu: GuestMenuData; cart: Cart | null; onSelect: () => void }) {
  const added = cart ? item.choices.reduce((a, c) => a + cart.qtyOf(c.id), 0) : 0;
  const p = priceFrom(item.choices);
  const parts = {
    photo: <Photo src={item.image} />, name: <span className="qm-name">{item.name}</span>, description: item.description ? <span className="qm-desc">{item.description}</span> : null,
    price: <span className="qm-price">{p.from && "from "}{price(menu.sym, p.price)}{!item.soldOut && item.choices.some((c) => c.special) && <em className="qm-special">{SPECIAL}</em>}</span>,
    add: item.soldOut ? <span className="qm-soldout">Sold out</span> : item.choices.length > 1 ? <button type="button" className="qm-add" onClick={onSelect} aria-label={`Select ${item.name}${added ? `, ${added} in your order` : ""}`}>Select{added > 0 && ` (${added})`}</button>
      : cart ? <AddOrCount cart={cart} id={item.choices[0]!.id} name={item.name} /> : null,
  };
  return (
    <article className={`qm-item${item.soldOut ? " is-soldout" : ""}`} data-item={item.id}>
      {menu.design?.item ? <DesignNodes nodes={menu.design.item} fill={parts} />
        : <>{parts.photo}<div className="qm-itemtext">{parts.name}{parts.description}<div className="qm-itemfoot">{parts.price}{parts.add}</div></div></>}
    </article>
  );
}

function Slider({ slides, onOpen }: { slides: MenuSlide[]; onOpen: (l: MenuSlide["link"]) => void }) {
  const [at, setAt] = useState(0);
  if (!slides.length) return null;
  return (
    <div>
      <div className="qm-slider" onScroll={(e) => { const b = e.currentTarget; setAt(Math.round((b.scrollLeft / Math.max(1, b.scrollWidth - b.clientWidth)) * (slides.length - 1))); }}>
        {slides.map((s) => {
          const cls = `qm-slide${s.image ? " has-image" : ""}${s.title || s.subtitle ? " has-text" : ""}`;
          const inner = <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {s.image && <img src={s.image} alt={s.title || s.subtitle ? "" : "Offer"} />}
            {(s.title || s.subtitle) && <span className="qm-slidetext"><b>{s.title}</b>{s.subtitle}</span>}
          </>;
          return s.link ? <button key={s.id} type="button" className={cls} onClick={() => onOpen(s.link)}>{inner}</button> : <div key={s.id} className={cls}>{inner}</div>;
        })}
      </div>
      {slides.length > 1 && <div className="qm-dots" aria-hidden>{slides.map((s, i) => <i key={s.id} className={i === at ? "is-on" : undefined} />)}</div>}
    </div>
  );
}

function BannerView({ b, onOpen }: { b: MenuSlide; onOpen: (l: MenuSlide["link"]) => void }) {
  const inner = <>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {b.image && <img src={b.image} alt={b.title || "Offer"} loading="lazy" />}
    {(b.title || b.subtitle) && <span className="qm-bannertext"><b>{b.title}</b>{b.subtitle}</span>}
  </>;
  return b.link ? <button type="button" className="qm-banner" onClick={() => onOpen(b.link)}>{inner}</button> : <div className="qm-banner">{inner}</div>;
}
