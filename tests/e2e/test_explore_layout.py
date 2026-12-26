"""E2E: the graph has the Explore pane to itself, and the details panel sits beside or over it (gm-graph-explorer-sp7q).

The ship-readiness judge measured #graphContainer against the pane with the details panel closed.
The pane was a column, so the closed panel (no width, but its full height) stacked under the graph:
the graph got 0 of 217 px on a landscape phone (844x390), 105 px at 320x568 and 309 of 547 px at
1280x720. Opened, the panel was a 350 px box in the bottom-left corner, and on a phone it replaced
the graph and ran under the footer.

The graph and the panel are now a row inside the pane. From 768 px the panel is a column on the
graph's right and the graph narrows to make room. Below 768 px it is a sheet over the bottom of the
graph, inside the pane, and the graph keeps its size.
"""

from __future__ import annotations

from typing import Any

import pytest
from playwright.sync_api import Page, expect


# Each size the judge measured, plus a portrait phone.
_SIZES = [(844, 390), (320, 568), (390, 844), (1280, 720), (1366, 768), (1440, 900)]

_PANEL_WIDTH = 350


def _box(page: Page, selector: str) -> dict[str, float]:
    box: dict[str, float] = page.evaluate(
        """(selector) => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
        }""",
        selector,
    )
    return box


def _open(page: Page, explore_url: str, width: int, height: int) -> None:
    page.set_viewport_size({"width": width, "height": height})
    page.goto(explore_url)
    page.wait_for_function("() => !!window.exploreApp")


def _graph_area(page: Page) -> dict[str, float]:
    """The part of the pane below the view toggle: what the graph and its panel share."""
    pane = _box(page, "#explorePane")
    toggle = _box(page, "#exploreViewToggle")
    return {"x": pane["x"], "y": toggle["bottom"], "right": pane["right"], "bottom": pane["bottom"]}


def _inside(inner: dict[str, float], outer: dict[str, Any]) -> bool:
    return (
        inner["x"] >= outer["x"] - 1
        and inner["y"] >= outer["y"] - 1
        and inner["right"] <= outer["right"] + 1
        and inner["bottom"] <= outer["bottom"] + 1
    )


def _overlaps(a: dict[str, float], b: dict[str, float]) -> bool:
    return a["x"] < b["right"] - 1 and b["x"] < a["right"] - 1 and a["y"] < b["bottom"] - 1 and b["y"] < a["bottom"] - 1


def _open_panel(page: Page) -> None:
    page.evaluate("window.exploreApp._onNodeClick('1', 'artist')")
    expect(page.locator("#infoPanelTitle")).not_to_have_text("Details", timeout=5000)
    # Wait for the slide (width from 768 px, a transform under it) to finish.
    page.wait_for_function(
        """() => {
            const panel = document.getElementById('infoPanel');
            return panel.getAnimations().length === 0;
        }"""
    )


# One page per test, resized for each size, rather than a test per size: every test the matrix
# collects runs in five browser projects and opens a browser context of its own
# (docs/release-compliance.md, "E2E browser-context budget").


@pytest.mark.e2e
def test_a_closed_panel_leaves_the_graph_the_whole_pane(page: Page, explore_url: str) -> None:
    for width, height in _SIZES:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        area = _graph_area(page)
        graph = _box(page, "#graphContainer")

        assert area["bottom"] - area["y"] > 0, size
        assert abs(graph["y"] - area["y"]) <= 1, (size, graph, area)
        assert abs(graph["bottom"] - area["bottom"]) <= 1, (size, graph, area)
        assert abs(graph["x"] - area["x"]) <= 1, (size, graph, area)
        assert abs(graph["right"] - area["right"]) <= 1, (size, graph, area)

        # The closed panel takes no room and draws nothing (it used to leave a 1 px border line).
        expect(page.locator("#infoPanel")).to_be_hidden()
        if width >= 768:
            assert _box(page, "#infoPanel")["width"] == 0, size

        # Every zoom control, and the empty graph's invitation with its examples, are inside the
        # graph, not clipped off it. The legend waits for a graph to key.
        expect(page.locator("#graphLegend")).to_be_hidden()
        for selector in ("#graphExamples", "#zoomInBtn", "#zoomOutBtn", "#zoomResetBtn", "#fullscreenBtn", "#shareBtn"):
            expect(page.locator(selector)).to_be_visible()
            assert _inside(_box(page, selector), graph), (size, selector, _box(page, selector), graph)
        # Nothing of the invitation is under the controls (at 320 px the column covered a chip).
        controls = _box(page, "#graphControls")
        for selector in ("#graphPlaceholderText", "#graphExamples"):
            assert not _overlaps(_box(page, selector), controls), (size, selector, _box(page, selector), controls)
        page.evaluate("window.exploreApp._onSearch('Radiohead')")
        expect(page.locator("#graphLegend")).to_be_visible(timeout=10_000)
        assert _inside(_box(page, "#graphLegend"), graph), (size, _box(page, "#graphLegend"), graph)


@pytest.mark.e2e
def test_from_768_px_the_open_panel_is_a_column_beside_the_graph(page: Page, explore_url: str) -> None:
    for width, height in [(1280, 720), (1440, 900), (2560, 1440), (844, 390)]:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        area = _graph_area(page)
        _open_panel(page)
        graph = _box(page, "#graphContainer")
        panel = _box(page, "#infoPanel")

        assert abs(panel["width"] - _PANEL_WIDTH) <= 1, (size, panel)
        # Side by side, both the full height of the area, and together its full width.
        for box in (graph, panel):
            assert abs(box["y"] - area["y"]) <= 1, (size, box, area)
            assert abs(box["bottom"] - area["bottom"]) <= 1, (size, box, area)
        assert abs(graph["x"] - area["x"]) <= 1, (size, graph, area)
        assert abs(graph["right"] - panel["x"]) <= 1, (size, graph, panel)
        assert abs(panel["right"] - area["right"]) <= 1, (size, panel, area)

        # The drawing follows the narrower graph, so the force layout centres on what can be seen.
        page.wait_for_function(
            """() => {
                const c = document.getElementById('graphContainer');
                const svg = document.getElementById('graphSvg');
                return Number(svg.getAttribute('width')) === c.clientWidth
                    && Number(svg.getAttribute('height')) === c.clientHeight;
            }"""
        )

        page.locator("#closePanelBtn").click()
        page.wait_for_function("() => document.getElementById('infoPanel').getAnimations().length === 0")
        graph = _box(page, "#graphContainer")
        assert abs(graph["right"] - area["right"]) <= 1, (size, graph, area)


@pytest.mark.e2e
def test_under_768_px_the_open_panel_is_a_sheet_over_the_graph(page: Page, explore_url: str) -> None:
    for width, height in [(320, 568), (390, 844), (767, 1024)]:
        size = f"{width}x{height}"
        _open(page, explore_url, width, height)
        area = _graph_area(page)
        before = _box(page, "#graphContainer")
        _open_panel(page)
        graph = _box(page, "#graphContainer")
        panel = _box(page, "#infoPanel")
        footer = _box(page, ".legal-footer")

        # The graph keeps its size: the sheet lies over it rather than pushing it away.
        assert graph == before, (size, graph, before)
        expect(page.locator("#infoPanel")).to_be_visible()
        # The sheet spans the graph's width, sits on the bottom of the pane, and leaves the top of the
        # graph showing. It ends above the footer instead of running under it.
        assert abs(panel["x"] - graph["x"]) <= 1, (size, panel, graph)
        assert abs(panel["right"] - graph["right"]) <= 1, (size, panel, graph)
        assert abs(panel["bottom"] - area["bottom"]) <= 1, (size, panel, area)
        assert panel["y"] > area["y"] + 1, (size, panel, area)
        assert panel["bottom"] <= footer["y"] + 1, (size, panel, footer)
        # Its close button can be reached.
        close = page.locator("#closePanelBtn")
        expect(close).to_be_in_viewport()
        close.click()
        expect(page.locator("#infoPanel")).to_be_hidden()
