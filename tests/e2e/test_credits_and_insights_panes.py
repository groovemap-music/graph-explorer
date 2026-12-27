"""E2E: Credits and Insights show rows from the mock catalog, and Credits says why it has none.

The mock catalog (tests/explore_test_app.py) answers the credits routes and all the insights routes with
the shapes the panes read, so these tests need no Playwright routes of their own for the happy path. The
failure cases route one credits request at a time, so what is asserted is what the real browser rendered
for a status it was sent: no credits for a person, an unreachable catalog, and a refused request.
"""

from __future__ import annotations

import json
import re

import pytest
from playwright.sync_api import Page, expect


pytestmark = pytest.mark.e2e

PERSON = "Ann Other"


def _open_credits(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    page.locator('a.nav-link[data-pane="credits"]').click()


def _search_person(page: Page, name: str) -> None:
    box = page.locator("#creditsSearchInput")
    box.fill(name)
    page.locator("#creditsAutocompleteDropdown .autocomplete-item", has_text=name).first.click()


def test_credits_opens_on_a_leaderboard_row_and_a_person_shows_a_profile_and_a_release(page: Page, explore_url: str) -> None:
    _open_credits(page, explore_url)

    expect(page.locator(".credits-leaderboard-row").first).to_contain_text(PERSON)

    _search_person(page, PERSON)

    expect(page.locator("#creditsPersonName")).to_have_text(PERSON)
    expect(page.locator("#creditsReleaseList")).to_contain_text("Placeholder Album")
    expect(page.locator("#creditsMessage")).to_be_hidden()


def test_a_person_with_a_slash_in_their_name_opens_through_the_proxy(page: Page, explore_url: str) -> None:
    # The browser sends AC/DC as AC%2FDC. catalog-api's credits routes carry it whole since v0.22.0.
    _open_credits(page, explore_url)

    with page.expect_response(lambda r: "/api/credits/person/AC%2FDC/profile" in r.url) as answered:
        _search_person(page, "AC/DC")
    assert answered.value.status == 200

    expect(page.locator("#creditsPersonName")).to_have_text("AC/DC")
    expect(page.locator("#creditsReleaseList")).to_contain_text("Highway to Hell")
    expect(page.locator("#creditsMessage")).to_be_hidden()


def test_credits_has_the_same_side_padding_as_the_other_panes(page: Page, explore_url: str) -> None:
    _open_credits(page, explore_url)

    body = page.locator("#creditsPane .user-pane-body")
    pane_left = body.evaluate("el => el.getBoundingClientRect().left")
    input_left = page.locator("#creditsSearchInput").evaluate("el => el.getBoundingClientRect().left")

    assert input_left - pane_left >= 16


def test_a_person_with_no_credits_says_so_where_the_profile_would_be(page: Page, explore_url: str) -> None:
    _open_credits(page, explore_url)
    page.locator("#creditsSearchInput").fill("Nobody Known")
    page.evaluate("window.creditsPanel.showPerson('Nobody Known')")

    expect(page.locator("#creditsMessage")).to_contain_text('No credits found for "Nobody Known".')
    expect(page.locator("#creditsProfileCard")).to_be_hidden()


@pytest.mark.parametrize(
    ("status", "words"),
    [
        (503, "GrooveMap cannot reach its catalog right now"),
        (403, 'GrooveMap could not load credits for "Ann Other" (error 403)'),
    ],
)
def test_an_unreachable_or_refusing_catalog_says_which(page: Page, explore_url: str, status: int, words: str) -> None:
    page.route(
        re.compile(r".*/api/credits/(person|connections)/.*"),
        lambda route: route.fulfill(status=status, content_type="application/json", body=json.dumps({"detail": "no"})),
    )
    _open_credits(page, explore_url)
    page.evaluate(f"window.creditsPanel.showPerson('{PERSON}')")

    expect(page.locator("#creditsMessage")).to_contain_text(words)


def test_a_failed_leaderboard_says_why(page: Page, explore_url: str) -> None:
    page.route(re.compile(r".*/api/credits/role/.*"), lambda route: route.fulfill(status=503, body="{}", content_type="application/json"))
    _open_credits(page, explore_url)

    expect(page.locator("#creditsLeaderboardList")).to_contain_text("GrooveMap cannot reach its catalog right now")


def test_insights_opens_on_a_row_in_each_tile(page: Page, explore_url: str) -> None:
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(explore_url)
    page.locator('a.nav-link[data-pane="insights"]').click()

    expect(page.locator("#insightsTopArtists tbody tr").first).to_contain_text("The Placeholder Band")
    expect(page.locator("#insightsLabelLongevity tbody tr").first).to_contain_text("Placeholder Records")
    expect(page.locator("#insightsThisMonth .insights-anniversary-card").first).to_contain_text("Placeholder Album")
    expect(page.locator(".insights-completeness-row").first).to_contain_text("Releases")
    expect(page.locator("#insightsStatus")).not_to_be_empty()
    expect(page.locator("#insightsGenreChart")).not_to_contain_text("No trend data")
    assert errors == []


def test_a_leaderboard_that_answers_200_with_no_entries_says_so(page: Page, explore_url: str) -> None:
    page.route(
        re.compile(r".*/api/credits/role/.*"),
        lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps({"category": "production", "entries": []})),
    )
    _open_credits(page, explore_url)

    expect(page.locator("#creditsLeaderboardList")).to_contain_text("No one is on the leaderboard for this role yet.")
