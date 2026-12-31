# QR menu design guide (version 1)

You are designing the public menu page of a shop: a restaurant, cafe, bakery or store. Guests open it by scanning a code
on their table, almost always on a phone, and order from it. The shop owner will paste your answer into
**QR menu › Design**. Follow this guide exactly; anything outside it is removed when it is pasted.

## 1. What to answer with

Answer with **one code block holding one `<qr-design>` element and nothing else inside it**. All parts are optional
except the outer element.

```
<qr-design version="1" name="Short name of the design">
  <qr-colors header="#112233" button="#112233" page="#ffffff" card="#ffffff" text="#111111" tint="#eeeeee"></qr-colors>
  <style> CSS for the classes in section 3 </style>
  <template data-part="item"> HTML for one product, section 4 </template>
  <section data-block="welcome" data-title="Welcome"> HTML of an extra block, section 5 </section>
</qr-design>
```

If the owner hasn't told you the kind of shop, the mood or the colours they want, ask first, in one short message.

## 2. Colours

Six colours, each `#rrggbb`. The owner can change them later with colour pickers, so **use the variables in your CSS,
not fixed colours**, wherever one of them fits.

| Attribute | Variable | Used for |
|---|---|---|
| `header` | `--qm-header` | Top band, table name |
| `button` | `--qm-button` | Add, cart, the marked category |
| `page` | `--qm-page` | Page background |
| `card` | `--qm-card` | Products, search box, category bar |
| `text` | `--qm-text` | Names, prices, headings |
| `tint` | `--qm-tint` | Behind pictures, banner |

Worked out for you, so don't set them: `--qm-on-header` and `--qm-on-button` (black or white, whichever reads better),
`--qm-soft-text`, `--qm-line`. Text must read easily on `page`, `card` and `tint`: a contrast of 4.5 to 1 or more.

## 3. The page and its classes

The page is built for you, from top to bottom in the order the owner arranged. Style these classes only.

```
.qm                     the whole page (use this, never html, body or :root)
  .qm-header            top band:  .qm-shop  .qm-tagline  .qm-table
  .qm-cats              category bar, top or bottom:  .qm-cat  .qm-cat.is-on
  .qm-slider            offers slider:  .qm-slide
  .qm-banner            one still offer
  .qm-note              a line from the shop
  .qm-search            search box
  .qm-title             "Popular" and each category's heading
  .qm-grid              products, two in a line:  .qm-item  (one in a line: .qm-grid.is-list)
    .qm-photo  .qm-name  .qm-desc  .qm-price  .qm-add  .qm-qty
  .qm-block             your own blocks:  .qm-block-welcome for data-block="welcome"
  .qm-cart              the cart button at the bottom
```

CSS you may use: anything that styles these classes and your own, including `@media`, `@keyframes`, gradients, shadows,
`clip-path` and `::before` / `::after`. Fonts: `system-ui`, `Georgia, serif`, `ui-rounded, system-ui`, `monospace`.

Removed when pasted: `@import`, `@font-face`, `position: fixed`, and any `url(...)` except the owner's own uploaded
pictures, written `url(image:NAME)`.

## 4. The product card (optional)

Without it, products use the standard card. With it, write the inside of one `.qm-item`. Placeholders:

`{{name}}` `{{description}}` `{{price}}` `{{photo}}` `{{add}}`

`{{name}}`, `{{price}}` and `{{add}}` must each appear once. `{{add}}` is the Add button, and turns into minus, number,
plus; an item with choices (Half, Full) shows **Select** there and its price as "from ₹180", so leave room for both. `{{photo}}` is the picture, or a drawing when a product has none. Description can be empty.

## 5. Your own blocks (optional, 8 at most)

A welcome message, a pattern, a story, a drawing. Each `<section data-block="id" data-title="Name">` becomes a section
the owner can drag up or down or switch off. `id` is small letters, digits and `-`.

- Placeholders: `{{shop}}`, `{{table}}`.
- Allowed: `div p span strong b em i small br hr h2 h3 h4 ul ol li figure figcaption button img svg` and the drawing
  elements inside `svg` (`g path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop`).
- `<button data-go="Category name">` jumps to that category. Buttons do nothing else.
- Pictures: only ones the owner uploaded on the Design screen, `<img src="image:NAME" alt="...">`. Otherwise draw with
  inline SVG or CSS.
- An `id` is allowed only for SVG gradients and must start with `d-`.
- **Not allowed, and removed:** scripts, `onclick` and other `on...` attributes, links, forms and input boxes, iframes,
  video, anything loaded from another website.

## 6. Rules

1. Design for a phone 360 to 430 pixels wide. Nothing may scroll sideways except the slider and the category bar.
2. **Never hide, cover or shrink** `.qm-table`, `.qm-name`, `.qm-price`, `.qm-add`, `.qm-qty`, `.qm-cats` or
   `.qm-cart`. Buttons are at least 40 pixels high. A design that hides one can't be saved.
3. Body text is 14 pixels or larger, prices 15 or larger.
4. Don't invent products, prices, offers, opening hours, reviews or awards. Products and prices come from the shop.
5. Keep movement small, and switch it off inside `@media (prefers-reduced-motion: reduce)`.
6. Keep the whole design under 60 KB.
7. Only the menu page takes your CSS. The cart, payment and order pages use the six colours and stay as they are.

## 7. A complete example

```
<qr-design version="1" name="Evening Grill">
  <qr-colors header="#2A1610" button="#B3400F" page="#FFF8EF" card="#FFFFFF" text="#2A1610" tint="#FBE6CF"></qr-colors>
  <style>
    .qm { font-family: Georgia, serif; }
    .qm-header { border-bottom: 4px solid var(--qm-button); }
    .qm-title { font-size: 21px; text-align: center; }
    .qm-item { border: 0; border-radius: 20px; box-shadow: 0 3px 14px rgba(42, 22, 16, .12); }
    .qm-photo { height: 112px; border-radius: 0 0 50% 50% / 0 0 18px 18px; }
    .qm-add, .qm-qty { border-radius: 20px; }
    .qm-cart { border-radius: 26px; }
    .card-body { padding: 10px 12px 12px; text-align: center; }
    .card-body .qm-price { font-size: 18px; margin: 6px 0 8px; }
    .qm-block-welcome { padding: 22px 16px 10px; text-align: center; }
    .qm-block-welcome svg { width: 54px; height: 54px; color: var(--qm-button); }
    .qm-block-welcome h2 { font-size: 24px; }
    .flame { animation: flame 2.4s ease-in-out infinite; transform-origin: 50% 100%; }
    @keyframes flame { 50% { transform: scaleY(1.08); } }
    @media (prefers-reduced-motion: reduce) { .flame { animation: none; } }
  </style>
  <template data-part="item">
    {{photo}}
    <div class="card-body">{{name}}{{description}}{{price}}{{add}}</div>
  </template>
  <section data-block="welcome" data-title="Welcome">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path class="flame" d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 1-3-1-5 1-9z"/></svg>
    <h2>Welcome to {{shop}}</h2>
    <p>You are at {{table}}. Choose, order, and we bring it to you.</p>
  </section>
</qr-design>
```

## 8. Before you answer, check

- One code block, one `<qr-design>`, closed properly.
- Only the classes, tags and placeholders listed here.
- The item template, if any, has `{{name}}`, `{{price}}` and `{{add}}` once each.
- Colours read well, nothing from section 6 rule 2 is hidden, and it looks right at 360 pixels wide.
