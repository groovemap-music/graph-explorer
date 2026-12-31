"""E2E: the header fits the screen at every width, and every control in it can be reached (gm-graph-explorer-uklb).

The ship-readiness judge found a portrait phone laying the page out 524 px wide: at 320x568 and
390x844 the search button started at x=375, the theme toggle at 433 and Login at 475, and the
wordmark ran into the search control. `body` is `overflow: hidden`, so nothing could scroll them
into view, and Playwright could not click Login, the theme toggle or Ask. On an emulated phone the
browser also widened the layout viewport to 524 px, which put the fixed Ask pill at y=1081 of 844.

Below 640 px the logo stays and the wordmark goes, the search has a full-width row of its own, and
the utilities keep the right of the first row. From 640 px it is one row, with a search that
narrows to fit rather than pushing the utilities off the edge. The Ask pill is placed against the
visual viewport, the part of the page that is on screen.
"""

from __future__ import annotations

import re
from itertools import pairwise

import pytest
from playwright.sync_api import Page, expect

from tests.e2e.test_explore_layout import _box, _open


_PHONES = [(320, 568), (390, 844), (639, 900)]
_WIDE = [(640, 900), (768, 1024), (1280, 720)]

_MOCK_TOKEN = "mock-test-access-token-abc123"  # nosec B105
_LONG_EMAIL = "someone.with.a.rather.long.address@an-example-mail-provider.com"

# A control that cannot be clicked fails fast instead of spending the default 30 s.
_REACH_MS = 3000


def _assert_no_horizontal_overflow(page: Page, size: str) -> None:
    widths = page.evaluate(
        """() => ({
            document: document.documentElement.scrollWidth,
            body: document.body.scrollWidth,
            client: document.documentElement.clientWidth,
            window: window.innerWidth,
        })"""
    )
    assert widths["document"] <= widths["client"], (size, widths)
    assert widths["body"] <= widths["client"], (size, widths)
    # An emulated phone widens its layout viewport to fit a page that overflows.
    assert widths["window"] == widths["client"], (size, widths)


def _assert_on_screen(page: Page, selector: str, size: str) -> None:
    """The element lies wholly inside what is on screen, and a click would land on it."""
    box = _box(page, selector)
    screen = page.evaluate(
        """() => {
            const v = window.visualViewport;
            return v
                ? { x: v.offsetLeft, y: v.offsetTop, right: v.offsetLeft + v.width, bottom: v.offsetTop + v.height }
                : { x: 0, y: 0, right: window.innerWidth, bottom: window.innerHeight };
        }"""
    )
    assert box["width"] > 0, (size, selector, box)
    assert box["height"] > 0, (size, selector, box)
    assert box["x"] >= screen["x"] - 1, (size, selector, box, screen)
    assert box["y"] >= screen["y"] - 1, (size, selector, box, screen)
    assert box["right"] <= screen["right"] + 1, (size, selector, box, screen)
    assert box["bottom"] <= screen["bottom"] + 1, (size, selector, box, screen)
    page.locator(selector).click(trial=True, timeout=_REACH_MS)


# One page per test, resized for each size, rather than a test per size: every test the matrix
# collects runs in five browser projects and opens a browser context of its own
# (docs/release-compliance.md, "E2E browser-context budget").


@pytest.mark.e2e
def test_the_header_fits_and_every_control_can_be_reached(page: Page, explore_url: str) -> None:
    for width, height in _PHONES + _WIDE:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        _assert_no_horizontal_overflow(page, size)

        logo = _box(page, "#app-logo")
        search = _box(page, ".navbar-search")
        top_padding = logo["x"]
        if width < 640:
            # The wordmark is gone; the logo is what is left of the brand.
            expect(page.locator(".navbar-title")).to_be_hidden()
            expect(page.locator("#app-logo")).to_be_visible()
            # The search is a full-width row of its own, under the logo and the utilities.
            assert search["y"] >= logo["bottom"], (size, search, logo)
            assert search["y"] >= _box(page, "#navLoginBtn")["bottom"], (size, search)
            assert abs(search["x"] - top_padding) <= 1, (size, search, logo)
            assert abs(search["right"] - (width - top_padding)) <= 1, (size, search, logo)
        else:
            # One row: the wordmark beside the logo, then the search, then the utilities.
            expect(page.locator(".navbar-wordmark")).to_be_visible()
            wordmark = _box(page, ".navbar-wordmark")
            assert search["y"] < logo["bottom"], (size, search, logo)
            assert search["x"] >= wordmark["right"], (size, search, wordmark)
            assert search["right"] <= _box(page, "#theme-toggle")["x"], (size, search)

        # Every control in the header, and the Ask pill, is on screen and takes a click.
        for selector in ("#searchTypeBtn", "#searchInput", "#searchBtn", "#theme-toggle", "#navLoginBtn"):
            _assert_on_screen(page, selector, size)
        pill = '[data-testid="nlq-pill-collapsed"]'
        expect(page.locator(pill)).to_be_visible()
        _assert_on_screen(page, pill, size)
        # The search keeps a usable input: the type menu and the button do not squeeze it out.
        assert _box(page, "#searchInput")["width"] >= 120, (size, _box(page, "#searchInput"))


@pytest.mark.e2e
def test_a_signed_in_header_fits_with_a_long_email(page: Page, explore_url: str) -> None:
    page.set_viewport_size({"width": 320, "height": 568})
    page.goto(explore_url)
    page.wait_for_function("() => !!window.Alpine && !!Alpine.store('modals')")
    page.evaluate(f"window.localStorage.setItem('auth_token', '{_MOCK_TOKEN}')")
    page.reload()
    expect(page.locator("#userDropdown")).not_to_have_class(re.compile(r"\bhidden\b"), timeout=8000)
    page.locator("#userEmailDisplay").evaluate("(el, email) => { el.textContent = email; }", _LONG_EMAIL)

    # 700 px is above the phone layout, where the one-row header used to be pushed past the edge
    # by the account email just as the phone header was by the search.
    for width, height in [(320, 568), (390, 844), (700, 900), (1280, 720)]:
        size = f"{width}x{height}"
        page.set_viewport_size({"width": width, "height": height})
        _assert_no_horizontal_overflow(page, size)
        for selector in ("#searchBtn", "#theme-toggle", "#userMenuToggle"):
            _assert_on_screen(page, selector, size)

        # The account menu opens inside the screen.
        toggle = page.locator("#userMenuToggle")
        toggle.click()
        expect(page.locator("#logoutBtn")).to_be_visible()
        _assert_on_screen(page, "#logoutBtn", size)
        toggle.click()
        expect(page.locator("#logoutBtn")).to_be_hidden()


@pytest.mark.e2e
def test_a_short_landscape_header_is_one_row(page: Page, explore_url: str) -> None:
    """On a phone on its side the brand, the tabs, the search and the utilities share one row
    (gm-graph-explorer-e3kd): stacked, they took 97 px of a 390 px screen before the pane began."""
    for width, height in [(568, 320), (667, 375), (844, 390)]:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        _assert_no_horizontal_overflow(page, size)

        header = _box(page, ".navbar-header")
        assert header["height"] <= 52, (size, header)
        row = [_box(page, selector) for selector in ("#app-logo", ".navbar-tabs", ".navbar-search", "#theme-toggle")]
        for box in row:
            assert box["y"] >= header["y"] - 1 and box["bottom"] <= header["bottom"] + 1, (size, box, header)
        # Left to right: the logo, the tabs, the search, the utilities, none over another.
        for left, right in pairwise(row):
            assert left["right"] <= right["x"] + 1, (size, left, right)

        for selector in ("#searchTypeBtn", "#searchInput", "#searchBtn", "#theme-toggle", "#navLoginBtn"):
            _assert_on_screen(page, selector, size)
        assert _box(page, "#searchInput")["width"] >= 60, (size, _box(page, "#searchInput"))
        # The tabs scroll sideways inside their part of the row: the last one can be brought into view.
        last = page.locator(".navbar-tabs:not(.navbar-tabs-secondary) .nav-link").last
        last.scroll_into_view_if_needed()
        expect(last).to_be_in_viewport()
        last.click(trial=True, timeout=_REACH_MS)
