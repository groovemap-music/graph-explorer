"""E2E: a search that fails or finds nothing says so, where the answer would have been.

The 2026-12-14 ship-readiness judge (gm-graph-explorer-94pk) typed "Radiohed", pressed Enter against an
``/api/explore`` answering 404 ``{"error": "Artist not found"}``, and the screen did not change: the
placeholder still invited a search. The suggestion list had no "no matches" row, every ``/api`` call
answering the proxy's own 502 looked the same, and the Insights pane called its failed reads "no data yet".

Failures are stood in for with Playwright routes answering what the producer (or the proxy in front of it)
answers, so what is asserted is what the real browser showed for that answer.
"""

from __future__ import annotations

import json
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import Page, Route, expect


pytestmark = pytest.mark.e2e


def _is_path(path: str):
    # Exact path: "/api/explore" must not also catch "/api/explore/year-range" and the other explore routes.
    return lambda url: urlsplit(url).path == path


def _answer(status: int, body: dict[str, str]):
    def handler(route: Route) -> None:
        route.fulfill(status=status, content_type="application/json", body=json.dumps(body))

    return handler


def _open_explore(page: Page, explore_url: str) -> list[str]:
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(explore_url)
    page.wait_for_function("() => !!window.exploreApp")
    return errors


def _search(page: Page, text: str) -> None:
    search = page.locator("#searchInput")
    search.fill(text)
    search.press("Enter")


def test_an_artist_the_catalog_does_not_have_is_named_in_the_placeholder_slot(page: Page, explore_url: str) -> None:
    page.route(_is_path("/api/explore"), _answer(404, {"error": "Artist not found"}))
    errors = _open_explore(page, explore_url)

    _search(page, "Radiohed")

    placeholder = page.locator("#graphPlaceholder")
    expect(placeholder).to_be_visible()
    expect(page.locator("#graphPlaceholderText")).to_contain_text('No artist named "Radiohed"')
    expect(placeholder).not_to_contain_text("Search for an artist, genre, label, or style to start exploring")
    assert errors == [], f"the browser reported page errors: {errors}"


def test_a_failed_search_replaces_the_graph_that_was_up(page: Page, explore_url: str) -> None:
    errors = _open_explore(page, explore_url)
    _search(page, "Radiohead")
    expect(page.locator("#graphPlaceholder")).to_be_hidden()
    expect(page.locator("#graphSvg .node-label").first).to_be_attached()

    page.route(_is_path("/api/explore"), _answer(404, {"error": "Artist not found"}))
    _search(page, "Radiohed")

    expect(page.locator("#graphPlaceholderText")).to_contain_text('No artist named "Radiohed"')
    expect(page.locator("#graphSvg .node-label")).to_have_count(0)
    assert errors == [], f"the browser reported page errors: {errors}"


def test_an_unreachable_catalog_says_so_instead_of_inviting_a_search(page: Page, explore_url: str) -> None:
    # The proxy's own answer when catalog-api cannot be reached, on every /api call.
    page.route("**/api/**", _answer(502, {"error": "catalog-api is unavailable"}))
    errors = _open_explore(page, explore_url)

    page.locator("#searchInput").fill("Radiohead")
    suggestions = page.locator("#autocompleteDropdown")
    expect(suggestions).to_be_visible()
    expect(suggestions).to_contain_text("Suggestions are unavailable right now")

    page.locator("#searchInput").press("Enter")

    expect(page.locator("#graphPlaceholder")).to_be_visible()
    expect(page.locator("#graphPlaceholderText")).to_contain_text("GrooveMap cannot reach its catalog right now")
    assert errors == [], f"the browser reported page errors: {errors}"


def test_a_typo_with_no_suggestions_says_nothing_matched(page: Page, explore_url: str) -> None:
    # The mock catalog has Radiohead and no "Radiohed": its autocomplete answers an empty list.
    errors = _open_explore(page, explore_url)

    page.locator("#searchInput").fill("Radiohed")

    suggestions = page.locator("#autocompleteDropdown")
    expect(suggestions).to_be_visible()
    expect(suggestions.locator(".autocomplete-empty")).to_contain_text('No artist matches "Radiohed"')
    expect(suggestions.locator(".autocomplete-item")).to_have_count(0)
    assert errors == [], f"the browser reported page errors: {errors}"


def test_insights_that_cannot_be_read_are_not_called_not_computed_yet(page: Page, explore_url: str) -> None:
    page.route("**/api/insights/**", _answer(404, {"error": "Not Found"}))
    errors = _open_explore(page, explore_url)

    page.locator('a.nav-link[data-pane="insights"]').click()

    placeholder = page.locator("#insightsPlaceholder")
    expect(placeholder).to_be_visible()
    expect(placeholder).to_contain_text("GrooveMap cannot load its insights right now")
    expect(placeholder).not_to_contain_text("after the first computation cycle")
    assert errors == [], f"the browser reported page errors: {errors}"
