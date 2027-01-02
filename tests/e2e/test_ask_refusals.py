"""E2E: an Ask question catalog-api refuses says why, and survives the login (gm-graph-explorer-zlfj).

catalog-api refuses before the event stream opens, with a plain HTTP status and `{"error": ...}`: 401
for a question outside the public cache from a caller who is not signed in, and 429 with Retry-After
for a daily limit or the per-minute one. The pill used to show each as "Request failed", and never sent
the visitor's token, so signing in could not have helped.
"""

from __future__ import annotations

import json

import pytest
from playwright.sync_api import Page, Route, expect


_QUESTION = "Who produced Autobahn?"
_ANSWER = '[data-testid="nlq-pill-answer"]'
_INPUT = '[data-testid="nlq-pill-input"]'
_LOGIN = '[data-testid="nlq-answer-login"]'
_LIVE = '[data-testid="nlq-pill-live"]'


def _refuse(route: Route, status: int, error: str, headers: dict[str, str]) -> None:
    route.fulfill(status=status, headers=headers, content_type="application/json", body=json.dumps({"error": error}))


def _require_login(page: Page, *, valid: str = "Bearer mock-test-access-token-abc123") -> list[str | None]:
    """Answer Ask as catalog-api does: 401 without a valid token. Returns the Authorization of each question."""
    asked: list[str | None] = []

    def handler(route: Route) -> None:
        asked.append(route.request.headers.get("authorization"))
        if asked[-1] == valid:
            route.continue_()
        else:
            _refuse(route, 401, "Log in to ask a new question", {"WWW-Authenticate": "Bearer"})

    page.route("**/api/nlq/query", handler)
    return asked


def _ask(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    page.locator('[data-testid="nlq-pill-collapsed"]').click()
    page.locator(_INPUT).fill(_QUESTION)
    page.locator(_INPUT).press("Enter")


def _assert_fits(page: Page, selector: str) -> None:
    box = page.locator(selector).bounding_box()
    viewport = page.viewport_size
    assert box is not None and viewport is not None
    assert box["x"] >= 0 and box["x"] + box["width"] <= viewport["width"], (selector, box)
    assert box["y"] >= 0 and box["y"] + box["height"] <= viewport["height"], (selector, box)
    assert page.locator(selector).evaluate("el => el.scrollWidth <= el.clientWidth"), selector


@pytest.mark.e2e
def test_an_anonymous_question_survives_the_login_and_is_sent_only_by_the_visitor(page: Page, explore_url: str) -> None:
    page.set_viewport_size({"width": 320, "height": 568})
    asked = _require_login(page)
    _ask(page, explore_url)

    expect(page.locator(_ANSWER)).to_contain_text("Log in to ask a new question")
    expect(page.locator(_LIVE)).to_contain_text("Log in to ask a new question")
    expect(page.locator(_LIVE)).to_have_attribute("role", "status")
    expect(page.locator(_INPUT)).to_have_value(_QUESTION)
    for selector in (_ANSWER, _LOGIN):
        _assert_fits(page, selector)

    # The button shows a focus ring that the card does not cut off. Firefox draws the ring only once Tab
    # has moved the focus, and WebKit's Tab skips buttons by default, so Tab first and then focus it.
    page.locator(_INPUT).press("Shift+Tab")
    page.keyboard.press("Tab")
    page.locator(_LOGIN).focus()
    ring = page.locator(_LOGIN).evaluate(
        """el => {
            const style = getComputedStyle(el);
            const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            const button = el.getBoundingClientRect();
            const body = el.closest('.nlq-pill-body').getBoundingClientRect();
            return {style: style.outlineStyle, width: parseFloat(style.outlineWidth),
                    inside: button.left - reach >= body.left - 0.5 && button.bottom + reach <= body.bottom + 0.5};
        }"""
    )
    assert ring["style"] == "solid" and ring["width"] >= 2 and ring["inside"], ring

    page.keyboard.press("Enter")
    expect(page.locator("#loginEmail")).to_be_focused()
    page.locator("#loginEmail").fill("test@example.com")
    page.locator("#loginPassword").fill("testpassword")
    page.locator("#loginPassword").press("Enter")

    expect(page.locator("#authModal")).to_be_hidden()
    expect(page.locator(_ANSWER)).to_contain_text("You are logged in")
    expect(page.locator(_LOGIN)).to_have_count(0)
    expect(page.locator(_INPUT)).to_have_value(_QUESTION)
    expect(page.locator(_INPUT)).to_be_focused()
    assert asked == [None]

    page.locator(_INPUT).press("Enter")
    expect(page.locator(_ANSWER)).to_contain_text("Mock graph answer")
    assert asked == [None, "Bearer mock-test-access-token-abc123"]


@pytest.mark.e2e
def test_an_expired_session_ends_in_one_login_state(page: Page, explore_url: str) -> None:
    asked = _require_login(page, valid="Bearer another")
    page.add_init_script("localStorage.setItem('auth_token', 'expired')")
    _ask(page, explore_url)

    expect(page.locator(_ANSWER)).to_contain_text("Your session has ended. Log in again to ask.")
    expect(page.locator(_LOGIN)).to_have_count(1)
    expect(page.locator(_INPUT)).to_have_value(_QUESTION)
    # The rest of the page agrees: the stale session is gone.
    assert page.evaluate("() => localStorage.getItem('auth_token')") is None
    assert page.evaluate("() => window.authManager.isLoggedIn()") is False
    assert asked == ["Bearer expired"]


@pytest.mark.e2e
def test_a_daily_limit_and_a_short_one_are_told_apart(page: Page, explore_url: str) -> None:
    page.set_viewport_size({"width": 320, "height": 568})
    refusals = [
        ("You have asked today's allowance of new questions; try again tomorrow", "7200"),
        ("Rate limit exceeded: 10 per 1 minute", "40"),
    ]

    def handler(route: Route) -> None:
        error, wait = refusals.pop(0)
        _refuse(route, 429, error, {"Retry-After": wait})

    page.route("**/api/nlq/query", handler)
    _ask(page, explore_url)

    answer = page.locator(_ANSWER)
    expect(answer).to_have_text("You have reached your daily limit of questions. Try again in about 2 hours.")
    expect(page.locator(_LIVE)).to_contain_text("daily limit")
    expect(page.locator(_LOGIN)).to_have_count(0)
    _assert_fits(page, _ANSWER)
    expect(page.locator(_INPUT)).to_have_value(_QUESTION)

    page.locator(_INPUT).press("Enter")
    expect(answer).to_have_text("Too many questions in a short time. Try again in 40 seconds.")
    expect(page.locator(_INPUT)).to_have_value(_QUESTION)
