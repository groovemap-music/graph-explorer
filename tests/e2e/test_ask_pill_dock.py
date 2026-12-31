"""E2E: the Ask pill is docked in the footer row and sits under the modal layer (gm-graph-explorer-xkgz).

The ship-readiness judge found the pill floating 16 px above the bottom edge, centred, where it
covered "Source code" and "AGPL-3.0-only" (the links tests/test_source_legal_surface.py protects),
the "Model training" consent label, and, undimmed, the login backdrop. The pill now lives at the
right end of the footer row, which keeps that space free, and its z-index is below the modals'.
"""

from __future__ import annotations

import pytest
from playwright.sync_api import Page, expect

from tests.e2e.test_explore_layout import _box, _open


_SIZES = [(320, 568), (390, 844), (844, 390), (667, 375), (1280, 720), (1440, 900)]
_PILL = '[data-testid="nlq-pill-collapsed"]'


def _overlap(a: dict[str, float], b: dict[str, float]) -> bool:
    return a["x"] < b["right"] and b["x"] < a["right"] and a["y"] < b["bottom"] and b["y"] < a["bottom"]


@pytest.mark.e2e
def test_the_ask_pill_leaves_the_footer_links_uncovered(page: Page, explore_url: str) -> None:
    for width, height in _SIZES:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        expect(page.locator(_PILL)).to_be_visible()
        pill = _box(page, _PILL)
        footer = _box(page, ".legal-footer")

        # Docked in the footer row: inside the footer's band, at its right end.
        assert pill["y"] >= footer["y"] - 1 and pill["bottom"] <= footer["bottom"] + 1, (size, pill, footer)
        assert pill["right"] <= width, (size, pill)
        # Each link, as far as it shows: on a phone or a short screen the links are one line that
        # scrolls sideways (.legal-footer-links), and what has scrolled out of it is not drawn.
        line = _box(page, ".legal-footer-links") if width < 640 or height <= 500 else footer
        for index in range(page.locator(".legal-footer-links > *").count()):
            child = page.locator(".legal-footer-links > *").nth(index)
            box = child.evaluate(
                "el => { const r = el.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom}; }"
            )
            shown = {
                "x": max(box["x"], line["x"]),
                "y": max(box["y"], line["y"]),
                "right": min(box["right"], line["right"]),
                "bottom": min(box["bottom"], line["bottom"]),
            }
            if shown["right"] > shown["x"] and shown["bottom"] > shown["y"]:
                assert not _overlap(pill, shown), (size, index, pill, box)
        # A click on each link's centre lands on the link, not on the pill.
        for name in ("Source code", "AGPL-3.0-only"):
            link = page.get_by_role("link", name=name)
            box = link.bounding_box()
            assert box is not None, (size, name)
            top = page.evaluate(
                "([x, y]) => document.elementFromPoint(x, y)?.closest('a')?.textContent",
                [box["x"] + box["width"] / 2, box["y"] + box["height"] / 2],
            )
            assert top == name, (size, name, top)
            expect(link).to_be_visible()


@pytest.mark.e2e
def test_the_ask_pill_sits_under_the_login_modal(page: Page, explore_url: str) -> None:
    _open(page, explore_url, 1440, 900)
    page.locator("#navLoginBtn").click()
    expect(page.locator("#authModal")).to_be_visible()
    # Nothing of the pill is above the backdrop: what is under its centre is the modal.
    box = _box(page, _PILL)
    owner = page.evaluate(
        "([x, y]) => { const e = document.elementFromPoint(x, y); return e && !!e.closest('#authModal'); }",
        [box["x"] + box["width"] / 2, box["y"] + box["height"] / 2],
    )
    assert owner is True, box
