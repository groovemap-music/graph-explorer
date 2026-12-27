"""E2E: every visible body cell of a release table sits under its own header, at the widths the CSS changes.

The release tables hide and size columns by class at narrow widths (.col-label and .col-genre are
hidden at 1024 px and below). A body cell without its header's class stays visible while its header
is hidden, so the rest of the row shifts under the wrong headings. A unit test can check the class
names, but not what the browser lays out, so these tests measure the rendered table.
"""

from __future__ import annotations

import re
from typing import Any

import pytest
from playwright.sync_api import Page, Route, expect

from tests.e2e.test_credits_loading import _open_credits, _until
from tests.explore_test_app import MOCK_TOKEN


WIDTHS = [390, 768, 1024, 1280]

# Visible header and body cells of the table under `root`, first body row only. A cell counts as
# visible when the browser renders it: it has boxes and is not display:none.
_MEASURE = """
(root) => {
  const table = root.querySelector('table.release-table');
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
  const row = table.querySelector('tbody tr');
  return {
    heads: [...table.querySelectorAll('thead th')].filter(visible).map((th) => ({
      text: th.textContent.trim(),
      left: th.getBoundingClientRect().left,
    })),
    cells: [...row.querySelectorAll('td')].filter(visible).map((td) => ({
      text: td.textContent.trim(),
      left: td.getBoundingClientRect().left,
    })),
  };
}
"""

# Pixels of slack between a header's left edge and the cell under it: table columns share one edge.
EDGE_TOLERANCE_PX = 2


def _sign_in(page: Page) -> None:
    page.add_init_script(f"localStorage.setItem('auth_token', {MOCK_TOKEN!r});")


def _assert_columns_line_up(page: Page, root_selector: str, expected_heads: list[str]) -> None:
    """Visible cells match visible headers one for one, edge to edge, and the Year cell holds a year."""
    measured: dict[str, Any] = page.evaluate(_MEASURE, page.locator(root_selector).element_handle())
    heads, cells = measured["heads"], measured["cells"]

    assert [h["text"].split(" ")[0] for h in heads] == expected_heads, heads
    assert len(cells) == len(heads), f"{len(cells)} visible cells under {len(heads)} visible headers: {heads} vs {cells}"
    for head, cell in zip(heads, cells, strict=True):
        assert abs(head["left"] - cell["left"]) <= EDGE_TOLERANCE_PX, (head, cell)

    year_index = next(i for i, h in enumerate(heads) if h["text"].startswith("Year"))
    assert re.fullmatch(r"\d{4}", cells[year_index]["text"]), (heads[year_index], cells[year_index])


# Visible header words at each width. At 1024 px and below the CSS hides Label and Genre, in the
# header and in the body alike, so both drop out together.
COLLECTION_HEADS = {
    390: ["Artist", "Release", "Year", "Rating"],
    768: ["Artist", "Release", "Year", "Rating"],
    1024: ["Artist", "Release", "Year", "Rating"],
    1280: ["Artist", "Release", "Label", "Year", "Genre", "Rating"],
}


@pytest.mark.e2e
@pytest.mark.parametrize("width", WIDTHS)
@pytest.mark.parametrize(
    ("pane", "root_selector"),
    [("collection", "#collectionBody"), ("wantlist", "#wantlistBody")],
)
def test_collection_and_wantlist_cells_sit_under_their_headers(page: Page, explore_url: str, pane: str, root_selector: str, width: int) -> None:
    """Signed in, at each width, the first row's visible body cells line up with the visible headers."""
    _sign_in(page)
    page.set_viewport_size({"width": width, "height": 900})
    page.goto(explore_url)
    page.locator(f'[data-pane="{pane}"]').first.click()

    expect(page.locator(f"{root_selector} table.release-table tbody tr").first).to_be_visible(timeout=10_000)
    _assert_columns_line_up(page, root_selector, COLLECTION_HEADS[width])


@pytest.mark.e2e
@pytest.mark.parametrize("width", WIDTHS)
def test_missing_table_cells_sit_under_their_headers(page: Page, explore_url: str, width: int) -> None:
    """The Missing table shares the release-table class; its header and body must line up at each width."""
    page.set_viewport_size({"width": width, "height": 900})
    page.goto(explore_url)
    # Build the table the Missing pane builds, in the page, so the test does not depend on a catalog artist.
    page.evaluate(
        """
        () => {
          const releases = [{ title: 'Kid A', artist: 'Radiohead', label: 'Parlophone', year: 2000, genres: ['Electronic'] }];
          const table = window.userPanes._buildGapTable(releases, 1, 0, () => {}, false);
          table.id = 'gapProbe';
          document.body.appendChild(table);
        }
        """
    )
    # The Missing table has no column classes, so no CSS rule hides or sizes its columns: all seven
    # headers and cells stay at every width.
    _assert_columns_line_up(page, "#gapProbe", ["Title", "Artist", "Label", "Year", "Media", "Genre", "Status"])


@pytest.mark.e2e
def test_credits_leaderboard_requests_the_category_the_select_shows(page: Page, explore_url: str) -> None:
    """Opening Credits with no person loads the category the select shows, Production, not a fixed one."""
    requested: list[str] = []

    def leaderboard(route: Route) -> None:
        requested.append(route.request.url)
        route.fulfill(status=200, content_type="application/json", body='{"entries": []}')

    page.route(re.compile(r".*/api/credits/role/.*"), leaderboard)
    _open_credits(page, explore_url)

    expect(page.locator("#creditsLeaderboardCategory")).to_have_value("production")
    _until(page, lambda: len(requested) > 0, "the leaderboard request")
    assert len(requested) == 1, requested
    assert "/api/credits/role/production/top" in requested[0], requested
