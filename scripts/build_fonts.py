"""Reduce the fonts in ``fonts/`` to the characters that the phone page needs.

Usage (from any directory)::

    pip install fonttools brotli
    python scripts/build_fonts.py

Every original font has 9 MB, too much for a phone. This script keeps the
characters of the bus data and of the page, plus the 5401 most common
characters of Big5 and some others for the names on the base map. The
traditional font lacks a few of them (such as U+6559 and U+93AE), which come
from the simplified one. Run it again if new stop names contain characters
outside this set; until then, the phone draws those with its own font.

The style sheet ``fonts/phone.css`` is written as well. The map draws text with
the local font that has the name of its own font, so the reduced fonts are also
registered under those names.
"""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
FONTS = ROOT / "fonts"
# Fonts by priority: characters missing in one are taken from the next.
SOURCES = ("GlowSansTC-Compressed-Regular", "GlowSansSC-Compressed-Regular")
PAGE_FAMILY = "Glow Sans Compressed"
# Names used by the "text-font" properties of OSM Bright and of app.js.
MAP_FAMILIES = ("Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic")
# Accented letters, punctuation and kana, for the names on the base map.
EXTRA_RANGES = (
    (0xA0, 0x24F),
    (0x300, 0x36F),
    (0x1E00, 0x1EFF),
    (0x2010, 0x2027),
    (0x3040, 0x30FF),
)
TEXT_FILES = (
    "data/stops.js",
    "data/diagrams.js",
    "app.js",
    "common.js",
    "details.js",
    "roads.js",
    "routes.js",
    "index.html",
    "routes.html",
)


def read_big5(first_lead: int, last_lead: int) -> set[int]:
    """Return the code points of the Big5 rows between two lead bytes."""
    trails = [*range(0x40, 0x7F), *range(0xA1, 0xFF)]
    result = set()
    for lead in range(first_lead, last_lead + 1):
        for trail in trails:
            try:
                result.add(ord(bytes((lead, trail)).decode("big5")))
            except UnicodeDecodeError:
                pass  # Not every position is assigned.
    return result


def find_needed() -> set[int]:
    """Return the code points that the page may have to draw."""
    texts = [(ROOT / name).read_text(encoding="utf-8") for name in TEXT_FILES]
    used = {ord(char) for text in texts for char in text if char >= " "}
    for first, last in ((0x20, 0x7E), *EXTRA_RANGES):
        used.update(range(first, last + 1))
    # The punctuation and the frequent characters of Big5.
    return used | read_big5(0xA1, 0xC6)


def reduce_font(name: str, code_points: set[int]) -> int:
    """Write a WOFF2 file with only some characters; return its size."""
    options = subset.Options()
    options.flavor = "woff2"
    options.hinting = False  # Phones have dense screens and ignore hints.
    options.desubroutinize = True  # Compresses better.
    font = subset.load_font(str(FONTS / f"{name}.otf"), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=code_points)
    subsetter.subset(font)
    target = FONTS / f"{name}.woff2"
    subset.save_font(font, str(target), options)
    return target.stat().st_size


def format_range(code_points: set[int]) -> str:
    """Format code points as a CSS unicode-range."""
    return ", ".join(f"U+{code:X}" for code in sorted(code_points))


def create_css(parts: list[tuple[str, set[int]]]) -> str:
    """Return the style sheet for the reduced fonts."""
    rules = [
        "/* Written by scripts/build_fonts.py. Only phones load this file. */",
        f':root {{\n  --font: "{PAGE_FAMILY}", "PingFang TC", sans-serif;\n}}',
    ]
    for family in (PAGE_FAMILY, *MAP_FAMILIES):
        for index, (name, code_points) in enumerate(parts):
            lines = [
                f'  font-family: "{family}";',
                f'  src: url("{name}.woff2") format("woff2");',
                "  font-display: swap;",
            ]
            if index > 0:
                lines.append(f"  unicode-range: {format_range(code_points)};")
            rules.append("@font-face {\n" + "\n".join(lines) + "\n}")
    return "\n\n".join(rules) + "\n"


def main() -> None:
    """Build the reduced fonts and their style sheet."""
    needed = find_needed()
    parts: list[tuple[str, set[int]]] = []
    for name in SOURCES:
        with TTFont(FONTS / f"{name}.otf", lazy=True) as font:
            available = needed & set(font.getBestCmap())
        parts.append((name, available))
        needed -= available
    with ProcessPoolExecutor() as executor:
        sizes = executor.map(reduce_font, *zip(*parts))
        for (name, code_points), size in zip(parts, sizes):
            print(f"{len(code_points)} characters, {size >> 10} KiB: {name}")
    css = create_css(parts)
    (FONTS / "phone.css").write_text(css, encoding="utf-8", newline="\n")
    print(f"{len(needed)} characters are in none of the fonts")


if __name__ == "__main__":
    main()
