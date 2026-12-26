"""Subset the Material Symbols Outlined font to the icons the UI uses.

The full font is 4 MB and ships about 4,000 icons; the UI uses about a hundred. This keeps the
ligature for each icon name the pages and scripts mention and drops the rest, with all four
variable axes intact so every size and weight renders as before.

It is a developer tool, not a build step: the result is committed under
explore/fonts/material-symbols/ and scripts/build-web-assets.sh copies it into the vendor
directory. Re-run it when an icon is added or when the material-symbols package version changes:

    npm --prefix explore ci --ignore-scripts
    uv run --with fonttools --with brotli scripts/subset-icons.py

tests/test_icon_font.py fails when a page or script uses an icon the committed subset lacks.
"""

import hashlib
import json
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parent.parent
SOURCE_FONT = ROOT / "explore/node_modules/material-symbols/material-symbols-outlined.woff2"
OUT_DIR = ROOT / "explore/fonts/material-symbols"
STATIC = ROOT / "explore/static"

# A whole quoted string, or text between tags, that is a single snake_case word. An icon name set
# from script (textContent = 'check') is one of these; so are many ordinary words, which are only
# kept when the font has an icon of that name. Keeping an extra icon costs a kilobyte or two.
CANDIDATE = re.compile(r"""(?:['"`]|>\s*)([a-z][a-z0-9_]*)(?=['"`]|\s*<)""")


def ligature_names(font: TTFont) -> set[str]:
    names: set[str] = set()
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for table in lookup.SubTable:
            table = getattr(table, "ExtSubTable", table)
            for ligatures in getattr(table, "ligatures", {}).values():
                names.update(lig.LigGlyph for lig in ligatures)
    return names


def candidates() -> set[str]:
    found: set[str] = set()
    for page in [*STATIC.glob("*.html"), *sorted((STATIC / "js").glob("*.js"))]:
        found.update(CANDIDATE.findall(page.read_text(encoding="utf-8")))
    return found


def main() -> None:
    font = TTFont(SOURCE_FONT)
    wanted = sorted(candidates() & ligature_names(font))

    # Keep only the wanted ligature rules. The subsetter's own closure would otherwise keep every
    # ligature whose letters survive, which is all of them.
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for table in lookup.SubTable:
            table = getattr(table, "ExtSubTable", table)
            for first, ligatures in list(getattr(table, "ligatures", {}).items()):
                ligatures[:] = [lig for lig in ligatures if lig.LigGlyph in wanted]
                if not ligatures:
                    del table.ligatures[first]

    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.layout_closure = False
    options.notdef_outline = True
    options.name_IDs = ["*"]
    options.glyph_names = False
    subsetter = subset.Subsetter(options)
    subsetter.populate(glyphs=wanted, unicodes=[ord(c) for c in "abcdefghijklmnopqrstuvwxyz0123456789_"])
    subsetter.subset(font)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    target = OUT_DIR / "material-symbols-outlined.woff2"
    font.flavor = "woff2"
    font.save(target)

    package = json.loads((SOURCE_FONT.parent / "package.json").read_text(encoding="utf-8"))
    manifest = {
        "source": {"package": "material-symbols", "version": package["version"], "file": SOURCE_FONT.name},
        "font": target.name,
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        "icons": wanted,
    }
    (OUT_DIR / "subset.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"{len(wanted)} icons, {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()
