#!/usr/bin/env python3
"""Regenerate the season-stamped web icons ("SFGL" over the year).

The app icon is the one place the season year is baked into pixels instead of
read from SEASON, so it cannot follow the build — someone has to re-run this on
rollover day (it is the last item in the Season Rollover checklist, next to
bumping SEASON).

    pip install fonttools pillow cairosvg
    npm pack @fontsource/montserrat && tar xzf fontsource-montserrat-*.tgz
    python3 scripts/generate-season-icons.py 2027 package/files

run it as part of the SEASON bump, in the same commit.

Writes public/favicon/{favicon.svg, favicon.ico, favicon-96x96.png,
apple-touch-icon.png, web-app-manifest-192x192.png, web-app-manifest-512x512.png}.

The SVG is built from Montserrat glyph OUTLINES (no <text>, so it renders the
same without the font installed), and every PNG is rasterised from that one SVG
so the five files can never disagree. The layout constants were fitted against
the 2026 icon: reproducing 2026 with them matches the old PNG to within
anti-aliasing.

The Android/iOS launcher icons are Capacitor defaults with no year in them, so
nothing needs regenerating there.
"""
import sys, os, io
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from PIL import Image

BG = '#081228'
FG = '#ffffff'
# (text, weight, ink-top, ink-bottom, ink-left, ink-right) on the 512 canvas.
ROWS = [
    ('SFGL', 700, 131, 234, 41, 472),
    (None, 300, 303, 400, 43, 467),  # the year
]


def row_path(font, text, top, bottom, left, right):
    """Glyph outlines for `text`, tracked so the ink exactly spans left..right
    and the cap-height-ish ink exactly spans top..bottom."""
    gs = font.getGlyphSet()
    cmap = font.getBestCmap()
    names = [cmap[ord(c)] for c in text]
    # Ink bounds in font units at scale 1, with zero tracking.
    from fontTools.pens.boundsPen import BoundsPen
    xs, ys, x = [], [], 0
    pieces = []
    for n in names:
        bp = BoundsPen(gs); gs[n].draw(bp)
        b = bp.bounds
        pieces.append((n, x, b))
        xs += [x + b[0], x + b[2]]; ys += [b[1], b[3]]
        x += gs[n].width
    ink_h = max(ys) - min(ys)
    scale = (bottom - top) / ink_h
    # Tracking: spread the remaining horizontal slack across the gaps.
    natural_w = (max(xs) - min(xs)) * scale
    track = ((right - left) - natural_w) / (len(text) - 1)
    d = []
    for i, (n, gx, b) in enumerate(pieces):
        pen = SVGPathPen(gs, ntos=lambda v: f'{v:.2f}'.rstrip('0').rstrip('.'))
        ox = left + (gx - min(xs)) * scale + track * i
        # font y is up; SVG y is down. Baseline offset puts ink-top at `top`.
        oy = top + max(ys) * scale
        tp = TransformPen(pen, (scale, 0, 0, -scale, ox, oy))
        gs[n].draw(tp)
        d.append(pen.getCommands())
    return ''.join(d)


def build_svg(year, fontdir):
    paths = []
    for text, weight, top, bottom, left, right in ROWS:
        f = TTFont(os.path.join(fontdir, f'montserrat-latin-{weight}-normal.woff'))
        paths.append(row_path(f, text or str(year), top, bottom, left, right))
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
        # scripts/test-hardening.mjs reads the year back out of this to compare with SEASON.
        f'<title>SFGL {year}</title>'
        f'<rect width="512" height="512" fill="{BG}"/>'
        f'<path fill="{FG}" d="{"".join(paths)}"/></svg>\n'
    )


def rasterise(svg, sizes):
    import cairosvg
    return {
        s: Image.open(io.BytesIO(cairosvg.svg2png(bytestring=svg.encode(), output_width=s, output_height=s))).convert('RGB')
        for s in sizes
    }


if __name__ == '__main__':
    year, fontdir = sys.argv[1], sys.argv[2]
    dest = sys.argv[3] if len(sys.argv) > 3 else 'public/favicon'
    svg = build_svg(year, fontdir)
    open(os.path.join(dest, 'favicon.svg'), 'w').write(svg)
    im = rasterise(svg, [16, 32, 48, 96, 180, 192, 512])
    im[96].save(os.path.join(dest, 'favicon-96x96.png'))
    im[180].save(os.path.join(dest, 'apple-touch-icon.png'))
    im[192].save(os.path.join(dest, 'web-app-manifest-192x192.png'))
    im[512].save(os.path.join(dest, 'web-app-manifest-512x512.png'))
    im[48].save(os.path.join(dest, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48)],
                append_images=[im[16], im[32]])
    print('wrote', year, 'icons to', dest)
