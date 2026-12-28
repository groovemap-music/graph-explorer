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
    for applied in (
        "Set the trend range to 1980 to 1990",
        "Found a path from Kraftwerk to Daft Punk",
        "Showed credits for Kraftwerk",
        "Opened Top Artists in Insights",
        "Suggested 1 follow-up question",
    ):
        expect(log).to_contain_text(f"✓ {applied}")
    # Nothing has been explored, so there is no graph to filter or highlight on.
    expect(log).to_contain_text("✗ Could not filter the graph (there is no graph to filter yet)")
    expect(log).to_contain_text("✗ Could not highlight the path (none of those nodes is on the graph)")
    expect(log).not_to_contain_text("✓ Filtered")
    expect(log).not_to_contain_text("✓ Highlighted")

    # And each ticked action really changed the page.
    assert page.evaluate("window.exploreApp.trends.getRange()") == {"from": 1980, "to": 1990}
    expect(page.locator("#pathFromInput")).to_have_value("Kraftwerk")
    expect(page.locator("#pathToInput")).to_have_value("Daft Punk")
    expect(page.locator("#creditsSearchInput")).to_have_value("Kraftwerk")
    expect(page.locator("#creditsReleaseList")).to_contain_text("Trans-Europe Express")
    expect(page.locator('.nav-link[data-pane="insights"].active')).to_be_visible()
    expect(page.locator('[data-insight-tile="top_artists"]')).to_have_class(re.compile(r"\binsights-tile-focused\b"))
    expect(page.locator('[data-testid="nlq-followup-chip"]')).to_have_text(["Who produced Autobahn?"])


@pytest.mark.e2e
def test_show_credits_for_a_person_the_catalog_lacks_is_shown_as_failed_not_ticked(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    _ask(page, "Show unknown credits")

    log = page.locator(".nlq-action-log")
    expect(log).to_contain_text("✗ Could not show credits (the catalog has no credits for Nobody Known)")
    expect(log).not_to_contain_text("✓ Showed credits")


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
    expect(log).to_contain_text("✓ Filtered by year: 1990")
    expect(log).to_contain_text("✓ Highlighted a path of 1 node")
    expect(page.locator("#timelineYearLabel")).to_have_text("1990")
    expect(page.locator("#graphContainer .node-highlighted")).to_have_count(1)


@pytest.mark.e2e
def test_an_answer_that_seeds_the_graph_explores_it_on_an_empty_page(page: Page, explore_url: str) -> None:
    """seed_graph explores what it names, not bare dots under the invitation (gm-graph-explorer-wxdx).

    The mock seeds Kraftwerk (an artist) and Kling Klang (a label). Its explore answers
    Kraftwerk as itself and any other label as Warp Records, and every expand with the same two releases.
    """
    page.goto(explore_url)
    placeholder = page.locator("#graphPlaceholder")
    expect(placeholder).to_be_visible()

    _ask(page, "What labels has Kraftwerk released on?")

    expect(page.locator(".nlq-action-log")).to_contain_text("✓ Replaced the graph with 2")
    labels = page.locator("#graphContainer .node-label")
    # The first entity is centred the way a search centres it, the second drawn beside it, and
    # both with their releases.
    expect(labels.filter(has_text=re.compile(r"^Kraftwerk$"))).to_have_count(1, timeout=15_000)
    expect(labels.filter(has_text=re.compile(r"^Warp Records$"))).to_have_count(1, timeout=15_000)
    expect(labels.filter(has_text=re.compile(r"^OK Computer$"))).to_have_count(1)
    expect(placeholder).to_be_hidden()

    graph = page.evaluate(
        """() => {
            const g = window.exploreApp.graph;
            const end = (e) => (typeof e === 'object' ? e.id : e);
            const targets = new Set(g.links.map((l) => end(l.target)));
            return {
                centre: g.centerName,
                roots: g.nodes.filter((n) => n.isRoot).map((n) => n.name),
                bare: g.nodes.filter((n) => !n.isCenter && !n.isRoot && !targets.has(n.id)).map((n) => n.name),
                okComputer: g.nodes.filter((n) => n.id === 'child-release-10').length,
                okComputerFrom: g.links.filter((l) => end(l.target) === 'child-release-10').map((l) => end(l.source)),
            };
        }"""
    )
    assert graph["centre"] == "Kraftwerk"
    assert graph["roots"] == ["Warp Records"]
    # No dot is drawn loose, and the release both put out is drawn once, linked to both.
    assert graph["bare"] == []
    assert graph["okComputer"] == 1
    assert {"cat-releases", "root-label-100/cat-releases"} <= set(graph["okComputerFrom"])


@pytest.mark.e2e
def test_the_answer_footer_never_shows_internal_action_names(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    _ask(page, "Do every action")
    log = page.locator(".nlq-action-log")
    for raw in ("switch_pane", "seed_graph", "filter_graph", "highlight_path", "find_path", "show_credits"):
        expect(log).not_to_contain_text(raw)
