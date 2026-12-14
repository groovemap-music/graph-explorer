"""E2E: each Ask action changes the page, or the pill names it as a failure (gm-graph-explorer-nufl).

The ship-readiness judge answered /api/nlq/query with seven actions and the pill ticked all seven
while the page stayed exactly as it was. The mock answers "every action" with those seven.
"""

from __future__ import annotations

import re

import pytest
from playwright.sync_api import Page, expect


def _ask(page: Page, query: str) -> None:
    page.locator('[data-testid="nlq-pill-collapsed"]').click()
    input_el = page.locator('[data-testid="nlq-pill-input"]')
    input_el.fill(query)
    input_el.press("Enter")
    expect(page.locator('[data-testid="nlq-pill-answer"]')).to_be_visible(timeout=15_000)


@pytest.mark.e2e
def test_every_action_on_an_empty_page_does_its_job_or_says_why_not(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    _ask(page, "Do every action")

    log = page.locator(".nlq-action-log")
    for applied in ("set_trend_range", "find_path", "show_credits", "open_insight_tile", "suggest_followups"):
        expect(log).to_contain_text(f"✓ {applied}")
    # Nothing has been explored, so there is no graph to filter or highlight on.
    expect(log).to_contain_text("✗ filter_graph (there is no graph to filter yet)")
    expect(log).to_contain_text("✗ highlight_path (none of those nodes is on the graph)")
    expect(log).not_to_contain_text("✓ filter_graph")
    expect(log).not_to_contain_text("✓ highlight_path")

    # And each ticked action really changed the page.
    assert page.evaluate("window.exploreApp.trends.getRange()") == {"from": 1980, "to": 1990}
    expect(page.locator("#pathFromInput")).to_have_value("Kraftwerk")
    expect(page.locator("#pathToInput")).to_have_value("Daft Punk")
    expect(page.locator("#creditsSearchInput")).to_have_value("Kraftwerk")
    expect(page.locator('.nav-link[data-pane="insights"].active')).to_be_visible()
    expect(page.locator('[data-insight-tile="top_artists"]')).to_have_class(re.compile(r"\binsights-tile-focused\b"))
    expect(page.locator('[data-testid="nlq-followup-chip"]')).to_have_text(["Who produced Autobahn?"])


@pytest.mark.e2e
def test_filter_and_highlight_apply_to_an_explored_graph(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    search = page.locator("#searchInput")
    search.fill("Radiohead")
    search.press("Enter")
    expect(page.locator("#graphContainer svg circle").first).to_be_visible(timeout=15_000)
    # The timeline learns the catalog's years once the graph is drawn.
    expect(page.locator("#timelineToggleBtn")).to_be_visible(timeout=15_000)

    _ask(page, "Do every action")

    log = page.locator(".nlq-action-log")
    expect(log).to_contain_text("✓ filter_graph")
    expect(log).to_contain_text("✓ highlight_path")
    expect(page.locator("#timelineYearLabel")).to_have_text("1990")
    expect(page.locator("#graphContainer .node-highlighted")).to_have_count(1)
