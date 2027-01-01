"""
Builds src/app/fonts/currency-signs.woff2 (bundled by app/globals.css, so it ships under /_next/static): a tiny font with only the two new Gulf currency signs, so every phone, PC
and printer page can draw them even when its own fonts can't (docs/06 §19, lib/currency-signs.ts).

  U+20C1  SAUDI RIYAL SIGN   (Unicode 17.0, Sept 2025)
  U+20C3  UAE DIRHAM SIGN    (Unicode 18.0, Sept 2026)

The riyal sign is the official artwork from the Saudi Central Bank (scripts/assets/saudi-riyal-sama.svg, from
https://www.sama.gov.sa/en-US/Currency/SRS/Pages/Guideline.aspx), scaled to sit on the baseline. The dirham sign is
drawn here from straight strokes and arcs after CBUAE's published design. Change the numbers below and run again:

  python3 -m venv /tmp/ft && /tmp/ft/bin/pip install fonttools brotli skia-pathops
  /tmp/ft/bin/python scripts/build-currency-font.py
"""
import math
import re
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from fontTools.ttLib.removeOverlaps import removeOverlaps

UPM, ASC, DESC, CAP = 1000, 900, -250, 720
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src" / "app" / "fonts" / "currency-signs.woff2"
RIYAL_SVG = ROOT / "scripts" / "assets" / "saudi-riyal-sama.svg"

Pt = tuple[float, float]


def arc(cx: float, cy: float, r: float, a0: float, a1: float, steps: int = 24) -> list[Pt]:
    """Points on a circle from angle a0 to a1 (degrees, counter-clockwise positive)."""
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / steps)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / steps))) for i in range(steps + 1)]


def thick_arc(cx: float, cy: float, r: float, w: float, a0: float, a1: float) -> list[Pt]:
    """A stroke of width w along a circle of (centre-line) radius r."""
    return arc(cx, cy, r + w / 2, a0, a1) + arc(cx, cy, r - w / 2, a1, a0)


def rect(x0: float, y0: float, x1: float, y1: float) -> list[Pt]:
    return [(x0, y0), (x0, y1), (x1, y1), (x1, y0)]


def slanted_bar(x0: float, x1: float, y_at_x0: float, slope: float, h: float) -> list[Pt]:
    """A parallelogram from x0 to x1 rising `slope` per unit, `h` tall."""
    y_at_x1 = y_at_x0 + slope * (x1 - x0)
    return [(x0, y_at_x0), (x0, y_at_x0 + h), (x1, y_at_x1 + h), (x1, y_at_x1)]


def draw(contours: list[list[Pt]]):
    pen = TTGlyphPen(None)
    for c in contours:
        # TrueType: outer contours run clockwise (negative signed area with y up)
        area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(c, c[1:] + c[:1]))
        pts = list(reversed(c)) if area > 0 else c
        pen.moveTo(tuple(round(v) for v in pts[0]))
        for p in pts[1:]:
            pen.lineTo(tuple(round(v) for v in p))
        pen.closePath()
    return pen.glyph()


STEM = 92  # stroke width of the upright strokes
BAR = 74   # stroke width of the cross bars

def svg_glyph(path: Path, height: float, left: float):
    """An SVG's <path>s as a TrueType glyph: `height` units tall on the baseline, `left` units in from the origin."""
    svg = path.read_text()
    _, _, _, vb_h = (float(v) for v in re.search(r'viewBox="([^"]+)"', svg).group(1).split())
    k = height / vb_h
    pen = TTGlyphPen(None)
    # SVG runs y down: flip it (which also flips the winding, so turn the contours back round)
    tp = TransformPen(Cu2QuPen(pen, max_err=1, reverse_direction=True), (k, 0, 0, -k, left, vb_h * k))
    for d in re.findall(r'\sd="([^"]+)"', svg):
        parse_path(d, tp)
    return pen.glyph()


# ⃁ Saudi riyal: SAMA's own drawing, a little taller than the capitals as in their guidelines.
riyal = svg_glyph(RIYAL_SVG, height=760, left=60)

# UAE dirham: a capital D crossed by two level bars that run out past both sides.
D_X, R_OUT = 175, CAP / 2
dirham = draw([
    rect(D_X, 0, D_X + STEM, CAP),                                   # stem
    rect(D_X, CAP - STEM, D_X + 150, CAP),                           # top of the bowl
    rect(D_X, 0, D_X + 150, STEM),                                   # foot of the bowl
    thick_arc(D_X + 150, CAP / 2, R_OUT - STEM / 2, STEM, 90, -90),  # the bowl
    rect(55, 268, 760, 268 + BAR - 10),                              # lower bar
    rect(55, 452 - BAR + 10, 760, 452),                              # upper bar
])

notdef = draw([rect(80, 0, 520, CAP), rect(150, 70, 450, CAP - 70)])

fb = FontBuilder(UPM, isTTF=True)
names = [".notdef", "uni20C1", "uni20C3"]
fb.setupGlyphOrder(names)
fb.setupCharacterMap({0x20C1: "uni20C1", 0x20C3: "uni20C3"})
fb.setupGlyf({".notdef": notdef, "uni20C1": riyal, "uni20C3": dirham})
glyf = fb.font["glyf"]
fb.setupHorizontalMetrics({n: (w, glyf[n].xMin if glyf[n].numberOfContours else 0) for n, w in ((".notdef", 600), ("uni20C1", 800), ("uni20C3", 820))})
fb.setupHorizontalHeader(ascent=ASC, descent=DESC)
fb.setupNameTable({"familyName": "Quikpair Currency", "styleName": "Regular", "uniqueFontIdentifier": "Quikpair Currency Regular 1.0", "version": "Version 1.0"})
fb.setupOS2(sTypoAscender=ASC, sTypoDescender=DESC, usWinAscent=ASC, usWinDescent=-DESC, sCapHeight=CAP, sxHeight=520, fsType=0)
fb.setupPost()
removeOverlaps(fb.font)
fb.font.flavor = "woff2"
OUT.parent.mkdir(parents=True, exist_ok=True)
fb.save(str(OUT))
print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")
