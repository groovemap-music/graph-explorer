"""E2E: the first load carries what the page needs, and the rest arrives when a pane asks for it (gm-graph-explorer-tfcc).

The ship-readiness judge measured 12.8 MB over 79 requests, uncompressed and never cached. Plotly
(4.8 MB) was a blocking script in the head, three.js (2.1 MB) loaded before anyone opened Strata,
and a 4 MB icon font shipped for the roughly one hundred icons the page uses. The icons must still
be icons: a subset that dropped the ligatures draws the icon's name as text instead.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from urllib.parse import urlparse

import pytest
from playwright.sync_api import Page, expect


# Generous against what the page needs; the full set was 12.8 MB, and the page without Plotly,
# three.js and the 4 MB font is under 2 MB before compression.
_FIRST_LOAD_BYTES = 3_000_000


_ROOT = Path(os.environ.get("GROOVEMAP_E2E_ROOT") or Path(__file__).resolve().parents[2])


def _shipped_size(url: str, served: int) -> int:
    """Return the size of what a user downloads for `url`.

    `just e2e` serves the page's own scripts wrapped in Istanbul's counters, which more than doubles
    them (7.9 MB against 3 MB) and is not what ships. The pristine copy of a script is kept under
    .build/e2e-original while it is instrumented, so the budget measures that. Every other response
    (HTML, CSS, fonts, images) is served as shipped and is measured as served.
    """
    relative = Path("explore/static") / urlparse(url).path.lstrip("/")
    if relative.suffix != ".js" or relative.parts[:3] != ("explore", "static", "js"):
        return served
    for candidate in (_ROOT / ".build/e2e-original" / relative, _ROOT / relative):
        if candidate.is_file():
            return candidate.stat().st_size
    return served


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
    shipped = sum(_shipped_size(url, size) for url, size in responses)
    assert shipped < _FIRST_LOAD_BYTES, f"the first load ships {shipped} bytes against a budget of {_FIRST_LOAD_BYTES}"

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


@pytest.mark.e2e
def test_the_first_screen_offers_examples_that_draw_a_graph_or_open_the_atlas(page: Page, explore_url: str) -> None:
    """The first screen gives a new visitor something to do (gm-graph-explorer-vxdg).

    The ship-readiness judge found a blank canvas, a five-colour legend for a graph that was not
    there, and one sentence; Strata and the Genre Atlas were behind a search and a tab. Under the
    sentence there are now three example searches and one that opens the Atlas, and the legend
    waits for a graph. They cost the first load nothing: no explore call until one is chosen.
    """
    explores: list[str] = []
    page.on("request", lambda request: explores.append(request.url) if "/api/explore?" in request.url else None)
    page.goto(explore_url, wait_until="networkidle")
    page.wait_for_function("() => !!window.exploreApp")

    examples = page.locator("#graphExamples")
    expect(page.locator("#graphPlaceholderText")).to_have_text("Search for an artist, genre, label, or style to start exploring")
    for name in ("Kraftwerk", "Electronic", "Warp Records", "Open the Genre Atlas"):
        expect(examples.get_by_role("button", name=name)).to_be_visible()
    expect(page.locator("#graphLegend")).to_be_hidden()
    assert explores == []

    # An example runs its search, as if it had been typed: the graph is drawn, the legend with it,
    # and the address records the search.
    examples.get_by_role("button", name="Kraftwerk").click()
    expect(page.locator("#graphPlaceholder")).to_be_hidden(timeout=10_000)
    expect(page.locator("#graphSvg .node-label").first).to_be_attached(timeout=10_000)
    expect(page.locator("#graphLegend")).to_be_visible()
    expect(page.locator("#searchInput")).to_have_value("Kraftwerk")
    assert len(explores) == 1 and "name=Kraftwerk" in explores[0] and "type=artist" in explores[0], explores
    assert "name=Kraftwerk" in page.url and "type=artist" in page.url, page.url

    # On a fresh first screen, the Atlas example opens the Genres pane, which opens on the atlas.
    page.goto(explore_url)
    page.wait_for_function("() => !!window.exploreApp")
    examples.get_by_role("button", name="Open the Genre Atlas").click()
    expect(page.locator("#genresPane")).to_have_class(re.compile(r"\bactive\b"))
    expect(page.locator("#atlasTitle")).to_have_text("Genre Atlas")
    expect(page.locator("#atlasSummary")).to_contain_text("16 genres", timeout=15_000)
