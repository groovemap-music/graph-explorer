"""E2E: the graph, Strata, the Genre Atlas and the login dialog fit small and landscape screens (gm-graph-explorer-e3kd).

The 2026-12-26 re-judge measured, on a landscape phone (844x390), a 167 px tall graph, a 524x114 px
Strata stage and a Genre Atlas entirely below the fold, under 179 px of header, tabs, view toggle
and hint and over a 44 px footer (F7). At 320x568, 667x375 and 844x390 the login dialog opened under
the header, which covered its title and close button (F8). The graph was a small cluster at 1:1
until its animation had run to rest, with labels on top of each other (F14). At 320 px the legend
covered the graph and the details sheet showed one row (F15), and the Ask pill offered a keyboard
shortcut on touch screens (F20).

A short landscape screen now folds the chrome into as few rows as it can (styles.css, strata.css,
strata-atlas.css); the dialogs sit above the header and scroll inside the screen; the graph runs
most of its layout before the first frame and fits what it gives; under 400 px the legend is a
button; and the shortcut badge is only drawn for a mouse.
"""

from __future__ import annotations

import os
import re
from typing import Any

import pytest
from playwright.sync_api import Page, expect

from tests.e2e.test_explore_layout import _box, _inside, _open, _open_panel, _overlaps
from tests.explore_test_app import MOCK_TOKEN


# One page per test, resized for each size, rather than a test per size: every test the matrix
# collects runs in five browser projects and opens a browser context of its own
# (docs/release-compliance.md, "E2E browser-context budget").

_LANDSCAPE = [(844, 390), (667, 375)]
_ARTIST = "The Placeholder Band"

# Where the graph's nodes, labels, controls and legend are on screen. A label is measured by its
# glyphs (getExtentOfChar), not by getBoundingClientRect: Firefox's box for SVG text adds about 3 px
# on each side that no glyph is drawn in, and Chromium's and WebKit's do not, so the same drawing
# read as overlapping in Firefox alone. A node is its shape and its label.
_DRAWING = """() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
    const glyphs = (text) => {
        const count = text.getNumberOfChars();
        if (!count) return box(text);
        const ctm = text.getScreenCTM();
        const first = text.getExtentOfChar(0);
        const last = text.getExtentOfChar(count - 1);
        const a = new DOMPoint(Math.min(first.x, last.x), Math.min(first.y, last.y)).matrixTransform(ctm);
        const b = new DOMPoint(Math.max(first.x + first.width, last.x + last.width), Math.max(first.y + first.height, last.y + last.height)).matrixTransform(ctm);
        return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y, right: b.x, bottom: b.y };
    };
    const union = (p, q) => {
        const x = Math.min(p.x, q.x), y = Math.min(p.y, q.y), right = Math.max(p.right, q.right), bottom = Math.max(p.bottom, q.bottom);
        return { x, y, width: right - x, height: bottom - y, right, bottom };
    };
    const nodes = [...document.querySelectorAll('#graphSvg g.graph-node')];
    const bodies = nodes.map((n) => box(n.querySelector('circle, rect')));
    const labels = nodes.map((n) => { const t = n.querySelector('text.node-label'); return { text: t.textContent, ...glyphs(t) }; });
    return {
        container: box(document.getElementById('graphContainer')),
        controls: box(document.getElementById('graphControls')),
        legend: box(document.getElementById('graphLegend')),
        nodes: nodes.map((_, i) => union(bodies[i], labels[i])),
        bodies,
        labels,
        categories: nodes.map((n) => !!n.querySelector('rect')),
    };
}"""


def _search(page: Page, name: str) -> None:
    search = page.locator("#searchInput")
    search.fill(name)
    search.press("Enter")


def _wait_for_settled_graph(page: Page) -> None:
    """The layout has run to rest and the drawing has been fitted to the graph (graph.js _setLayoutState)."""
    expect(page.locator("#graphContainer svg .graph-node").first).to_be_visible(timeout=15_000)
    expect(page.locator("#graphContainer")).to_have_attribute("data-graph-layout", "settled", timeout=20_000)


def _show_pane(page: Page, pane: str) -> None:
    # A nav click can be dropped before the handlers bind, and Firefox can drop one: retry once.
    link = page.locator(f"[data-pane='{pane}']")
    link.click()
    try:
        expect(page.locator(f"#{pane}Pane")).to_have_class(re.compile(r"\bactive\b"), timeout=2_000)
    except AssertionError:
        link.click()
        expect(page.locator(f"#{pane}Pane")).to_have_class(re.compile(r"\bactive\b"), timeout=5_000)


def _assert_no_horizontal_overflow(page: Page, size: str) -> None:
    widths = page.evaluate("() => ({ document: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })")
    assert widths["document"] <= widths["client"], (size, widths)


def _assert_reachable(page: Page, selector: str, size: str) -> None:
    """Scrolled into view (a toolbar row scrolls sideways), the control is on screen and takes a click."""
    control = page.locator(selector)
    control.scroll_into_view_if_needed()
    box = _box(page, selector)
    viewport = page.viewport_size
    assert viewport is not None
    assert box["width"] > 0 and box["height"] > 0, (size, selector, box)
    assert box["x"] >= -1 and box["right"] <= viewport["width"] + 1, (size, selector, box)
    assert box["y"] >= -1 and box["bottom"] <= viewport["height"] + 1, (size, selector, box)
    control.click(trial=True, timeout=3000)


def _topmost_is(page: Page, selector: str) -> bool:
    """A click at the element's centre lands on it, not on something drawn over it."""
    result: bool = page.evaluate(
        """(selector) => {
            const el = document.querySelector(selector);
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return !!hit && (hit === el || el.contains(hit));
        }""",
        selector,
    )
    return result


@pytest.mark.e2e
def test_a_landscape_phone_gives_the_graph_strata_and_atlas_most_of_the_screen(page: Page, explore_url: str) -> None:
    # Signed in, the personal tabs add a row: the tightest case.
    page.add_init_script(f"localStorage.setItem('auth_token', {MOCK_TOKEN!r});")
    for width, height in _LANDSCAPE:
        size = f"{width}x{height}"
        page.set_viewport_size({"width": width, "height": height})
        page.goto(explore_url)
        page.wait_for_function("() => !!window.exploreApp")
        expect(page.locator("#navSecondary")).to_be_visible(timeout=8000)
        _search(page, _ARTIST)
        expect(page.locator('[data-explore-view="strata"]')).to_be_enabled(timeout=15_000)
        # The view chosen at the last size is remembered; start each size on the graph.
        page.locator('[data-explore-view="graph"]').click()
        expect(page.locator("#exploreHint")).to_be_visible()
        _assert_no_horizontal_overflow(page, size)

        # The header is one row of brand, tabs, search and utilities, with the personal tabs under it.
        header = _box(page, ".navbar-header")
        assert header["height"] <= 90, (size, header)
        for selector in ("#app-logo", ".navbar-tabs .nav-link.active", "#searchInput", "#theme-toggle", "#userMenuToggle"):
            _assert_reachable(page, selector, size)

        footer = _box(page, ".legal-footer")
        graph = _box(page, "#graphContainer")
        # The view toggle and the hint share one row above the graph.
        assert abs(_box(page, "#exploreHint")["y"] - _box(page, "#exploreViewToggle")["y"]) <= 8, size
        assert graph["height"] > height / 2, (size, graph)
        assert graph["y"] >= header["bottom"] - 1 and graph["bottom"] <= footer["y"] + 1, (size, graph, footer)

        page.locator('[data-explore-view="strata"]').click()
        expect(page.locator('[data-explore-view="strata"]')).to_have_attribute("aria-pressed", "true")
        expect(page.locator("#strataView")).to_have_attribute("aria-busy", "false", timeout=15_000)
        # The renderer fills the stage's box once it has started; the box is what the layout gives it.
        stage = _box(page, "#strataView .strata-stage-wrap")
        assert stage["height"] > height / 2, (size, stage)
        assert stage["width"] > width / 2, (size, stage)
        assert stage["y"] >= header["bottom"] - 1 and stage["bottom"] <= footer["y"] + 1, (size, stage, footer)
        # The toolbar is one row beside the view toggle that scrolls sideways: its ends can be reached.
        assert _box(page, ".strata-toolbar")["bottom"] <= stage["y"] + 1, size
        for selector in ("#strataSearchInput", "#strataResetCameraBtn"):
            _assert_reachable(page, selector, size)

        _show_pane(page, "genres")
        expect(page.locator("#atlasSummary")).to_contain_text("16 genres, 140 styles, and 78 ghost copies", timeout=15_000)
        # The summary is written before the renderer module loads; the stage only gets its box once the
        # renderer has marked it, so wait for that and measure the wrapper the layout gives it.
        expect(page.locator("#genreAtlasMount .atlas-stage-wrap .strata-stage")).to_be_attached(timeout=15_000)
        atlas = _box(page, "#genreAtlasMount .atlas-stage-wrap")
        assert atlas["height"] > height / 2, (size, atlas)
        assert atlas["width"] > width / 2, (size, atlas)
        assert atlas["y"] >= header["bottom"] - 1 and atlas["bottom"] <= footer["y"] + 1, (size, atlas, footer)
        # The title stays on screen, beside the atlas, and the toolbar's ends can be reached.
        expect(page.locator("#atlasTitle")).to_be_in_viewport()
        for selector in ("#atlasYear", "#genreAtlasMount .atlas-toolbar .strata-tool-btn >> nth=-1"):
            control = page.locator(selector)
            control.scroll_into_view_if_needed()
            expect(control).to_be_in_viewport()
        _assert_no_horizontal_overflow(page, size)


@pytest.mark.e2e
def test_the_login_dialog_is_above_the_header_and_fits_the_screen(page: Page, explore_url: str) -> None:
    for width, height in [(320, 568), (667, 375), (844, 390), (390, 844), (1280, 720)]:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        page.locator("#navLoginBtn").click()
        dialog = page.locator("#authModal .app-modal-dialog")
        expect(dialog).to_be_visible()
        page.wait_for_function("() => document.getElementById('authModal').getAnimations({ subtree: true }).length === 0")

        box = _box(page, "#authModal .app-modal-dialog")
        assert box["y"] >= 0 and box["bottom"] <= height, (size, box)
        assert box["x"] >= 0 and box["right"] <= width, (size, box)
        # The title and the close button are on top: the header no longer covers them.
        for selector in ("#authModalLabel", "#authModal [aria-label='Close']"):
            assert _topmost_is(page, selector), (size, selector)
        # The header is under the dialog's backdrop, dimmed with the rest of the page.
        assert page.evaluate(
            """() => {
                const r = document.getElementById('navLoginBtn').getBoundingClientRect();
                const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return !!hit && !!hit.closest('#authModal');
            }"""
        ), size
        # The form scrolls inside the dialog: its last control can be brought into view and pressed,
        # and the title row stays where it was.
        page.locator("#loginSubmitBtn").scroll_into_view_if_needed()
        assert _topmost_is(page, "#loginSubmitBtn"), size
        assert _topmost_is(page, "#authModal [aria-label='Close']"), size

        page.locator("#authModal [aria-label='Close']").click()
        expect(page.locator("#authModal")).to_be_hidden()


@pytest.mark.e2e
def test_the_graph_fits_its_box_and_its_labels_do_not_overlap(page: Page, explore_url: str) -> None:
    for width, height in [(320, 568), (390, 844), (844, 390), (1440, 900), (2560, 1440)]:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        _search(page, "Radiohead")
        _wait_for_settled_graph(page)
        drawing: dict[str, Any] = page.evaluate(_DRAWING)
        container = drawing["container"]
        nodes = drawing["nodes"]
        assert len(nodes) >= 5, (size, len(nodes))

        # Every node and its label is inside the graph, clear of the zoom controls and the legend.
        for node in nodes:
            assert _inside(node, container), (size, node, container)
            assert not _overlaps(node, drawing["controls"]), (size, node, drawing["controls"])
            assert not _overlaps(node, drawing["legend"]), (size, node, drawing["legend"])

        # Fitted, not a small cluster: the drawing spans at least half the graph one way or the other.
        span_x = max(n["right"] for n in nodes) - min(n["x"] for n in nodes)
        span_y = max(n["bottom"] for n in nodes) - min(n["y"] for n in nodes)
        assert span_x >= container["width"] / 2 or span_y >= container["height"] / 2, (size, span_x, span_y, container)

        # No label sits on another label, nor on another node's shape. A category's label is drawn
        # inside its own box, so it is that box.
        labels, bodies = drawing["labels"], drawing["bodies"]
        for i, label in enumerate(labels):
            for j, other in enumerate(labels):
                if j > i:
                    assert not _overlaps(label, other), (size, label, other)
            for j, body in enumerate(bodies):
                if j != i and not drawing["categories"][i]:
                    assert not _overlaps(label, body), (size, label, body)


@pytest.mark.e2e
def test_at_320_px_the_legend_is_a_button_and_the_details_sheet_is_usable(page: Page, explore_url: str) -> None:
    _open(page, explore_url, 320, 568)
    _search(page, "Radiohead")
    _wait_for_settled_graph(page)

    toggle = page.locator("#graphLegendToggle")
    items = page.locator("#graphLegendItems")
    expect(toggle).to_be_visible()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    expect(items).to_be_hidden()
    graph = _box(page, "#graphContainer")
    legend = _box(page, "#graphLegend")
    assert legend["width"] <= 120 and legend["height"] <= 48, legend
    toggle.click()
    expect(items).to_be_visible()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    assert _inside(_box(page, "#graphLegend"), graph), (_box(page, "#graphLegend"), graph)
    toggle.click()
    expect(items).to_be_hidden()

    # The footer's links are one line: the graph is not squeezed by three.
    links = _box(page, ".legal-footer-links")
    assert links["height"] <= 32, links

    # The details sheet shows the entity's action and its facts, not one cut row.
    _open_panel(page)
    panel = _box(page, "#infoPanel")
    assert panel["height"] >= 0.6 * graph["height"], (panel, graph)
    body = _box(page, "#infoPanelBody")
    for selector in ("#infoPanelBody .explore-node-btn", "#infoPanelBody .detail-stat >> nth=0"):
        expect(page.locator(selector)).to_be_visible()
        row = page.locator(selector).evaluate(
            "el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; }"
        )
        assert _inside(row, body), (selector, row, body)

    # Wider, the key is open and its button is not shown.
    page.set_viewport_size({"width": 1280, "height": 720})
    expect(toggle).to_be_hidden()
    expect(items).to_be_visible()


# Chromium cannot emulate (pointer: coarse) from a context option, so the queries answer as a phone
# or a mouse would (as in test_graph_hint.py).
_FAKE_INPUT = """
const real = window.matchMedia.bind(window);
window.matchMedia = (q) => (/pointer:\\s*coarse|hover:\\s*none/.test(q)
    ? { ...real('all'), matches: %s, media: q } : real(q));
"""
_TOUCH_PROJECTS = {"iphone", "ipad"}


@pytest.mark.e2e
def test_the_ask_shortcut_is_offered_to_a_keyboard_and_not_to_a_touch_screen(page: Page, explore_url: str) -> None:
    pill = page.locator('[data-testid="nlq-pill-collapsed"]')
    badge = pill.locator("kbd")

    # The project's own input first: the emulated phones and tablets touch, the rest have a mouse.
    page.goto(explore_url)
    expect(pill).to_be_visible()
    touch = os.environ.get("GROOVEMAP_E2E_PROJECT", "chromium") in _TOUCH_PROJECTS
    expect(badge).to_have_count(0 if touch else 1)

    page.add_init_script(_FAKE_INPUT % ("false" if touch else "true"))
    page.reload()
    expect(pill).to_be_visible()
    expect(badge).to_have_count(1 if touch else 0)
    # Ask still opens from the pill itself.
    pill.click()
    expect(page.locator('[data-testid="nlq-pill-expanded"]')).to_be_visible()
