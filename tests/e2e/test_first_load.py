"""E2E: the first load carries what the page needs, and the rest arrives when a pane asks for it (gm-graph-explorer-tfcc).

The ship-readiness judge measured 12.8 MB over 79 requests, uncompressed and never cached. Plotly
(4.8 MB) was a blocking script in the head, three.js (2.1 MB) loaded before anyone opened Strata,
and a 4 MB icon font shipped for the roughly one hundred icons the page uses. The icons must still
be icons: a subset that dropped the ligatures draws the icon's name as text instead.
"""

from __future__ import annotations

import pytest
from playwright.sync_api import Page, expect


# Generous against what the page needs; the full set was 12.8 MB, and the page without Plotly,
# three.js and the 4 MB font is under 2 MB before compression.
_FIRST_LOAD_BYTES = 3_000_000


@pytest.mark.e2e
def test_the_first_load_is_light_and_loads_charts_when_one_is_drawn(page: Page, explore_url: str) -> None:
    responses: list[tuple[str, int]] = []

    def record(response) -> None:
        if response.url.startswith(explore_url):
            responses.append((response.url, len(response.body()) if response.ok else 0))

    page.on("response", record)
    page.goto(explore_url, wait_until="networkidle")
    page.wait_for_function("() => !!window.exploreApp")

    urls = [url for url, _ in responses]
    assert not [url for url in urls if "plotly" in url or "three" in url], urls
    assert sum(size for _, size in responses) < _FIRST_LOAD_BYTES

    # The icon is drawn from the subset font, not spelled out in the fallback face: the glyph is
    # square, the word is not.
    icon = page.locator("#exploreViewToggle .material-symbols-outlined").first
    expect(icon).to_be_visible()
    box = icon.bounding_box()
    assert box is not None
    assert box["width"] < 40, f"the icon renders as text: {box}"

    # The first chart to be drawn loads Plotly, once.
    assert page.evaluate("typeof window.Plotly") == "undefined"
    page.evaluate("window.ChartTheme.whenPlotly((P) => { window.__plotlyReady = typeof P.newPlot; })")
    page.wait_for_function("() => window.__plotlyReady === 'function'")
