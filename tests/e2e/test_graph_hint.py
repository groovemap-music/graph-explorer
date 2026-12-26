"""E2E: one line under the view toggle says what a click on a node does (gm-graph-explorer-5vc2).

The hint "Click for details, double-click to explore" used to exist only as an SVG <title>, which never
shows on touch. The line appears once the first graph has drawn (not before), is worded for the input in
use, is announced politely once, and stays dismissed across reloads.
"""

from __future__ import annotations

import os

import pytest
from playwright.sync_api import Page, expect


pytestmark = pytest.mark.e2e

_POINTER = "Click a node for details, double-click to expand it."
_TOUCH = "Tap a node for details, then choose Explore in the details to expand it."
# The emulated devices report (pointer: coarse); every other project has a mouse.
_TOUCH_PROJECTS = {"iphone", "ipad"}
_NATIVE = _TOUCH if os.environ.get("GROOVEMAP_E2E_PROJECT", "chromium") in _TOUCH_PROJECTS else _POINTER
# Chromium cannot emulate (pointer: coarse) from a context option, so the query answers as a phone would.
_FAKE_TOUCH = """
const real = window.matchMedia.bind(window);
window.matchMedia = (q) => (/pointer:\\s*coarse|hover:\\s*none/.test(q)
    ? { ...real('all'), matches: true, media: q } : real(q));
"""
# The reverse, for the touch projects: the queries answer as a desktop with a mouse would.
_FAKE_MOUSE = """
const real = window.matchMedia.bind(window);
window.matchMedia = (q) => (/pointer:\\s*coarse|hover:\\s*none/.test(q)
    ? { ...real('all'), matches: false, media: q } : real(q));
"""


def _search(page: Page, name: str = "Kraftwerk") -> None:
    search = page.locator("#searchInput")
    search.fill(name)
    search.press("Enter")
    expect(page.locator("#graphContainer svg .graph-node").first).to_be_visible(timeout=15_000)


def test_the_hint_appears_after_the_first_graph_and_not_before(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    page.wait_for_function("() => !!window.exploreApp")
    hint = page.locator("#exploreHint")
    expect(hint).to_be_hidden()

    _search(page)

    expect(hint).to_be_visible()
    # The wording follows the project's real input: a touch device must not get the pointer text, nor a mouse the touch text.
    expect(page.locator("#exploreHintText")).to_have_text(_NATIVE)
    # Under the view toggle, clear of the graph.
    toggle = page.locator("#exploreViewToggle").bounding_box()
    box = hint.bounding_box()
    graph = page.locator("#graphContainer").bounding_box()
    assert toggle and box and graph
    assert box["y"] >= toggle["y"] + toggle["height"] - 1
    assert box["y"] + box["height"] <= graph["y"] + 1
    # Announced once, politely, by a status region that is not the visible line.
    announce = page.locator("#exploreHintAnnounce")
    expect(announce).to_have_attribute("aria-live", "polite")
    expect(announce).to_have_text(_NATIVE)


def test_the_hint_is_worded_for_touch(page: Page, explore_url: str) -> None:
    page.add_init_script(_FAKE_TOUCH)
    page.goto(explore_url)
    _search(page)
    expect(page.locator("#exploreHintText")).to_have_text(_TOUCH)


def test_the_hint_is_worded_for_a_pointer(page: Page, explore_url: str) -> None:
    page.add_init_script(_FAKE_MOUSE)
    page.goto(explore_url)
    _search(page)
    expect(page.locator("#exploreHintText")).to_have_text(_POINTER)


def test_dismissing_the_hint_persists_across_reloads(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    _search(page)
    expect(page.locator("#exploreHint")).to_be_visible()

    page.get_by_role("button", name="Dismiss this hint").click()
    expect(page.locator("#exploreHint")).to_be_hidden()
    assert page.evaluate("() => localStorage.getItem('explore.graphHintDismissed')") == "1"

    page.reload()
    _search(page)
    expect(page.locator("#exploreHint")).to_be_hidden()


def test_the_hint_hides_in_the_strata_view(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    _search(page)
    expect(page.locator("#exploreHint")).to_be_visible()
    expect(page.locator('[data-explore-view="strata"]')).to_be_enabled(timeout=15_000)
    page.locator('[data-explore-view="strata"]').click()
    expect(page.locator("#exploreHint")).to_be_hidden()
    page.locator('[data-explore-view="graph"]').click()
    expect(page.locator("#exploreHint")).to_be_visible()
