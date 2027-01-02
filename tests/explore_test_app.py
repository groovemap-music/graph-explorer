"""Test application factory for graph-explorer E2E tests."""

import asyncio
import copy
import json
import os
import signal
import socket
import subprocess
import sys
from collections.abc import AsyncGenerator  # noqa: TC003  # Required for runtime annotation evaluation.
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, Header, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles


# Mock Neo4j data
MOCK_AUTOCOMPLETE_RESULTS: dict[str, list[dict[str, Any]]] = {
    "artist": [
        {"id": "1", "name": "Radiohead", "score": 9.5},
        {"id": "2", "name": "Radio Dept.", "score": 7.2},
        # Artists whose strata the mock route answers (STRATA_* below).
        {"id": "9001", "name": "The Placeholder Band", "score": 6.0},
        {"id": "too-large", "name": "Overlong Catalog", "score": 5.0},
        {"id": "timeout", "name": "Slow Reader", "score": 4.0},
    ],
    "genre": [
        {"id": "Rock", "name": "Rock", "score": 1.0},
        {"id": "Rockabilly", "name": "Rockabilly", "score": 1.0},
    ],
    "label": [
        {"id": "100", "name": "Warp Records", "score": 9.0},
        {"id": "101", "name": "Warp", "score": 7.0},
        # Two labels share the name "808": a bare name is ambiguous and only the id picks one.
        {"id": "808-a", "name": "808", "score": 5.0},
        {"id": "808-b", "name": "808", "score": 5.0},
    ],
}

# Nodes whose name holds a slash. catalog-api's `/api/node/{node_id:path}` answers for them, so the
# mock does too: a browser test that opens one has been through the proxy with its slash intact.
MOCK_SLASH_NAMED_NODES: dict[tuple[str, str], dict[str, Any]] = {
    ("AC/DC", "artist"): {"id": "AC/DC", "name": "AC/DC", "genres": ["Rock"], "styles": ["Hard Rock"], "release_count": 31, "groups": []},
    ("Funk / Soul", "genre"): {"id": "Funk / Soul", "name": "Funk / Soul", "release_count": 1204, "artist_count": 388},
}

# Label trends by id. The producer answers a bare name shared by several labels with 409 and the candidates.
MOCK_SHARED_LABEL_NAME = "808"
MOCK_LABEL_TRENDS: dict[str, list[dict[str, int]]] = {
    "808-a": [{"year": 1990, "count": 4}, {"year": 1994, "count": 2}],
    "808-b": [{"year": 2008, "count": 9}, {"year": 2011, "count": 6}],
}
# Explore and expand by label id. Each label of the shared name has its own centre and its own releases.
MOCK_SHARED_LABEL_EXPLORE: dict[str, dict[str, Any]] = {
    "808-a": {"id": "808-a", "name": "808", "release_count": 4, "artist_count": 2, "genre_count": 1},
    "808-b": {"id": "808-b", "name": "808", "release_count": 6, "artist_count": 3, "genre_count": 1},
}
MOCK_SHARED_LABEL_RELEASES: dict[str, list[dict[str, str]]] = {
    "808-a": [{"id": "a-1", "name": "808 Alpha Release", "type": "release"}],
    "808-b": [{"id": "b-1", "name": "808 Bravo Release", "type": "release"}],
}


def _shared_label_candidates() -> list[dict[str, str]]:
    """The labels that share MOCK_SHARED_LABEL_NAME, as the producer lists them in a 409."""
    return [{"id": row["id"], "name": row["name"]} for row in MOCK_AUTOCOMPLETE_RESULTS["label"] if row["name"] == MOCK_SHARED_LABEL_NAME]


def _shared_label_ambiguous() -> JSONResponse:
    candidates = _shared_label_candidates()
    return JSONResponse(
        content={
            "error": f"Label name '{MOCK_SHARED_LABEL_NAME}' is ambiguous: {len(candidates)} labels share it. Retry with id=<label id>.",
            "candidates": candidates,
        },
        status_code=409,
    )


MOCK_EXPLORE_RESULTS: dict[str, dict[str, Any]] = {
    "artist": {
        "id": "1",
        "name": "Radiohead",
        "release_count": 42,
        "label_count": 5,
        "alias_count": 2,
    },
    "genre": {
        "id": "Rock",
        "name": "Rock",
        "artist_count": 1000,
        "label_count": 200,
        "style_count": 50,
    },
    "label": {
        "id": "100",
        "name": "Warp Records",
        "release_count": 500,
        "artist_count": 120,
    },
}

# The artists Explore can center whose Discography Strata the mock route answers: the one the
# recorded fixture describes, and the two that make the route fail the way it does at scale.
MOCK_STRATA_ARTISTS: dict[str, dict[str, Any]] = {
    "the placeholder band": {"id": "9001", "name": "The Placeholder Band", "release_count": 169, "label_count": 4, "alias_count": 2},
    "overlong catalog": {"id": "too-large", "name": "Overlong Catalog", "release_count": 1356055, "label_count": 900, "alias_count": 0},
    "slow reader": {"id": "timeout", "name": "Slow Reader", "release_count": 80000, "label_count": 40, "alias_count": 0},
}
# The entities the page's example chips name (index.html, #graphExamples). Each answers as itself, so a
# chip draws the artist or genre it names and not the mock's default centre.
MOCK_EXAMPLE_ENTITIES: dict[tuple[str, str], dict[str, Any]] = {
    ("artist", "kraftwerk"): {"id": "3", "name": "Kraftwerk", "release_count": 31, "label_count": 3, "alias_count": 1},
    ("genre", "electronic"): {"id": "Electronic", "name": "Electronic", "artist_count": 800, "label_count": 150, "style_count": 40},
}
# The release years the timeline scrubber spans.
MOCK_YEAR_RANGE: dict[str, int] = {"min_year": 1985, "max_year": 2026}

# Mock auth data
MOCK_USER: dict[str, Any] = {
    "id": "00000000-0000-0000-0000-000000000001",
    "email": "test@example.com",
    "is_active": True,
    "created_at": "2026-01-01T00:00:00",
}

MOCK_TOKEN = "mock-test-access-token-abc123"  # nosec B105
# catalog-api's app-token prefix (api/app_tokens.py TOKEN_PREFIX): a delegated caller, not a session.
MOCK_APP_TOKEN_PREFIX = "dscg_"  # nosec B105

MOCK_COLLECTION: dict[str, Any] = {
    "releases": [
        {"id": "10", "title": "OK Computer", "artist": "Radiohead", "label": "Parlophone", "year": 1997},
        {"id": "11", "title": "Kid A", "artist": "Radiohead", "label": "Parlophone", "year": 2000},
    ],
    "total": 2,
    "offset": 0,
    "limit": 50,
    "has_more": False,
}

MOCK_WANTLIST: dict[str, Any] = {
    "releases": [
        {"id": "20", "title": "In Rainbows", "artist": "Radiohead", "label": "Self-released", "year": 2007},
    ],
    "total": 1,
    "offset": 0,
    "limit": 50,
    "has_more": False,
}

# Recommendations carry the impression and native identifiers the API issues with
# them. An outcome event is attributed to impression_id, and gm_id says what was
# recommended, so a row without both renders no outcome controls at all.
MOCK_RECOMMENDATIONS: dict[str, Any] = {
    "recommendations": [
        {
            "id": "30",
            "title": "Pablo Honey",
            "artist": "Radiohead",
            "year": 1993,
            "score": 0.85,
            "impression_id": "11111111-1111-1111-1111-111111111111",
            "gm_id": "gm:release:30",
        },
        {
            "id": "31",
            "title": "The Bends",
            "artist": "Radiohead",
            "year": 1995,
            "score": 0.72,
            "impression_id": "22222222-2222-2222-2222-222222222222",
            "gm_id": "gm:release:31",
        },
    ],
    "total": 2,
}

# Pressings of The Placeholder Band that the strata search finds, none of them drawn on the
# overview: a masterless EP two pages deep, a MusicBrainz-only pressing, and one the artist does not
# hold (the route answers its cursor with a 404, so the search moves on to the next hit). They are
# offered only to a search that asks for masters and releases together, as the strata search does.
MOCK_STRATA_SEARCH_HITS: list[dict[str, Any]] = [
    {"id": "999001", "name": "Cinder Amber EP (reissue)", "type": "release", "relevance": 0.95},
    {"id": "300150", "name": "Cinder Amber EP", "type": "release", "relevance": 0.9},
    {"id": "6f1c0030-0000-4000-8000-000000000030", "name": "Willow Orbit (MusicBrainz)", "type": "release", "relevance": 0.8},
]

# One candidate release the fit picker can find, and the profile the fit route
# answers for it. The profile is a full one — five components, every one with
# evidence, a native id and an impression — because the browser test walks the
# whole card and then reports an outcome against the impression it carries.
MOCK_RELEASE_SEARCH: dict[str, Any] = {
    "results": [
        {
            "id": "249504",
            "name": "Never Gonna Give You Up",
            "type": "release",
            "relevance": 0.91,
            "country": "UK",
            "metadata": {"artist": "Rick Astley", "year": 1987, "media_families": ["vinyl"], "genres": ["Electronic"]},
        },
    ],
    "total": 1,
    "facets": {"type": {"release": 1}},
    "pagination": {"limit": 20, "offset": 0},
}

# The barcode printed on that same release, and what looking it up answers
# (ADR 0011). The response carries a row from each catalog because one barcode is
# one pressing and both catalogs describe it: the browser test needs the picker to
# be shown a MusicBrainz row it cannot score beside the Discogs row it can.
MOCK_BARCODE = "5 012394 144777"
MOCK_NORMALIZED_BARCODE = "5012394144777"
MOCK_CATALOG_NUMBER = "PB 41447"
# A catalogue number with a slash in it, which catalog-api's `{value:path}` lookup route carries whole.
MOCK_SLASHED_CATALOG_NUMBER = "WARP/123"
MOCK_LOOKUP_PROVIDERS: dict[str, dict[str, str]] = {
    "barcode": {MOCK_NORMALIZED_BARCODE: "gm:release:249504"},
    "catalog_number": {MOCK_CATALOG_NUMBER: "gm:release:249504", MOCK_SLASHED_CATALOG_NUMBER: "gm:release:249504"},
    "matrix": {"PB 41447-A2": "gm:release:249504"},
}
MOCK_LOOKUP_RELEASES: list[dict[str, Any]] = [
    {
        "id": "249504",
        "source": "discogs",
        "title": "Never Gonna Give You Up",
        "artist": "Rick Astley",
        "year": 1987,
        "media_families": ["vinyl"],
    },
    {
        "id": "f4b7b1a0-0000-4000-8000-000000000001",
        "source": "musicbrainz",
        "title": "Never Gonna Give You Up",
        "artist": None,
        "year": 1987,
        "media_families": ["vinyl"],
    },
]

# The ADR 0011 markings and manufacturing credits the release detail carries.
MOCK_RELEASE_IDENTIFIERS: list[dict[str, Any]] = [
    {"type": "barcode", "value": MOCK_BARCODE, "description": None},
    {"type": "matrix_runout", "value": "PB 41447-A2", "description": "A side runout"},
]
MOCK_RELEASE_COMPANIES: list[dict[str, Any]] = [
    {"name": "Damont", "discogs_id": 12345, "role": "Pressed By", "role_category": "pressing", "catno": None},
]

# The fit route's body for a first-party session (tests/fixtures/fit-profile.json): five components,
# every one with evidence, a native id and an impression, because the browser test walks the whole
# card and then reports an outcome against the impression it carries. Each component also carries
# its uncapped `evidence_entries` (catalog-api docs/cratefit.md) over the recorded style atlas and
# the synthetic taste projection, so the landing point has one of everything to draw and to list.
FIT_PROFILE_FIXTURE = Path(__file__).parent / "fixtures" / "fit-profile.json"
MOCK_FIT_PROFILE: dict[str, Any] = json.loads(FIT_PROFILE_FIXTURE.read_text())["body"]


def fit_profile_response(authorization: str) -> dict[str, Any]:
    """The fit profile as the producer serves it to this caller.

    A first-party session gets each component's uncapped `evidence_entries`. An app token
    (catalog-api's `dscg_` prefix) never does, whatever its scopes: its body is the capped one.
    """
    body = copy.deepcopy(MOCK_FIT_PROFILE)
    if authorization.removeprefix("Bearer ").startswith(MOCK_APP_TOKEN_PREFIX):
        for component in body["components"].values():
            component.pop("evidence_entries", None)
    return body


MOCK_COLLECTION_STATS: dict[str, Any] = {
    "total_releases": 42,
    "unique_artists": 15,
    "unique_labels": 8,
    "average_rating": 4.2,
}


def _normalize_identifier(provider: str, value: str) -> str:
    """Apply the namespace's declared normalization, as ADR 0011 documents it.

    Duplicated here rather than imported because the explorer is a consumer: it
    vendors none of the producer's identifier vocabulary, and the point of the
    stub is to answer the way the producer answers without the explorer needing
    to know how. Kept to the three published rules and nothing else.
    """
    if provider == "barcode":
        return "".join(character for character in value if character.isdigit())
    if provider == "catalog_number":
        return " ".join(value.split()).upper()
    return " ".join(value.split())


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
    """Manage test app lifecycle."""
    yield


# Recorded GET /api/explore/strata bodies (tests/fixtures/strata-route.json): catalog-api's fold
# over an invented catalog at the promoted producer commit. No live database is read.
STRATA_FIXTURE = Path(__file__).parent / "fixtures" / "strata-route.json"
# Artist ids the strata mock answers with the route's errors.
STRATA_TOO_LARGE = "too-large"
STRATA_TIMEOUT = "timeout"
_COLLECTOR_FIELDS = ("state", "states", "recorded_at", "owned_copy_ids")


def _strata_cursor(focus: str) -> str:
    """The cursor the route answers under: a master or lane opens its release aggregate."""
    if focus.startswith("m:"):
        return "ra:" + focus
    if focus.startswith("nm:"):
        return "ra:" + focus
    return focus


def _anonymous(body: dict[str, Any]) -> dict[str, Any]:
    """A signed-in body as an anonymous caller sees it: no collector field anywhere."""
    body = json.loads(json.dumps(body))
    body["signed_in"] = False
    for plane in body["planes"]:
        for entry in [*plane["nodes"], *plane["aggregates"]]:
            for field in _COLLECTOR_FIELDS:
                entry.pop(field, None)
    return body


def strata_response(artist_id: str, focus: str | None, page: int, signed_in: bool) -> tuple[int, dict[str, Any]]:
    """The recorded strata body for a cursor and page, or the route's error for it."""
    if artist_id == STRATA_TOO_LARGE:
        return 422, {"error": f"Artist '{artist_id}' has 1356055 releases; strata draws at most 134051", "releases": 1356055, "max_releases": 134051}
    if artist_id == STRATA_TIMEOUT:
        return 504, {"error": "Strata query timed out — try again later"}
    recorded = json.loads(STRATA_FIXTURE.read_text())["responses"]
    cursor = _strata_cursor(focus) if focus else None
    pages = [entry for entry in recorded if entry["query"]["focus"] == cursor and entry["query"]["signed_in"] is True]
    if not pages:
        return 404, {"error": f"focus '{focus}' names nothing under this artist"}
    # A pressing is its own cursor and names its page, so the request's page is ignored for it.
    count = pages[0]["body"]["focus"]["pages"] if cursor and not cursor.startswith(("r:", "mb:")) else 1
    body = next(entry["body"] for entry in pages if entry["query"]["page"] == page % count)
    return 200, body if signed_in else _anonymous(body)


# A recorded GET /api/insights/style-atlas body (tests/fixtures/style-atlas.json): analytics-engine's
# read path over its layout and lifecycle rule, on a seeded synthetic catalogue with invented style
# names. No live database is read. The route does not serve landmark masters yet
# (gm-analytics-engine-k1ky), so synthetic ones (tests/fixtures/style-atlas-masters.json) are merged in.
STYLE_ATLAS_FIXTURE = Path(__file__).parent / "fixtures" / "style-atlas.json"
STYLE_ATLAS_MASTERS_FIXTURE = Path(__file__).parent / "fixtures" / "style-atlas-masters.json"


def style_atlas_response() -> dict[str, Any]:
    """The recorded style-atlas body, with the synthetic landmark masters."""
    body: dict[str, Any] = json.loads(STYLE_ATLAS_FIXTURE.read_text())["body"]
    body["masters"] = json.loads(STYLE_ATLAS_MASTERS_FIXTURE.read_text())["masters"]
    return body


# Synthetic GET /api/insights/style-atlas/cotags bodies: a bare list of {other, release_count, rank},
# best rank first, over the invented style names of the recorded atlas. "Phantom Fizz" is co-tagged
# but is not a style the atlas draws, so it is listed in the panel and gets no edge. A style with no
# entry has no co-tags (a 200 with an empty list, as the producer answers), and one style fails, so
# a journey can see the atlas stay usable when the read does not come back.
STYLE_COTAGS: dict[str, list[dict[str, Any]]] = {
    "Copper Drift": [
        {"other": "Rust Stomp", "release_count": 120, "rank": 1},
        {"other": "Phantom Fizz", "release_count": 90, "rank": 2},
        {"other": "Silver Wave", "release_count": 60, "rank": 3},
        {"other": "Amber Bop", "release_count": 40, "rank": 4},
    ],
}
FAILING_COTAGS_STYLE = "Solar Pulse"


# A synthetic GET /api/user/taste-projection body (tests/fixtures/taste-projection.json), over the
# invented style names of the recorded atlas and built with catalog-api's own fold. It is personal
# data, so the route answers only a signed-in caller and never lets it be cached.
TASTE_PROJECTION_FIXTURE = Path(__file__).parent / "fixtures" / "taste-projection.json"


def taste_projection_response() -> dict[str, Any]:
    """The synthetic taste-projection body."""
    body: dict[str, Any] = json.loads(TASTE_PROJECTION_FIXTURE.read_text())["body"]
    return body


# The person the Credits pane can open, and the rest of what its routes answer. Anyone else is a 404.
# Body shapes are the producers' own response models, read from their main branches:
#   credits   groovemap-music/catalog-api  api/models.py            @ 3b23578 (PersonProfileResponse, PersonCreditsResponse,
#             PersonTimelineResponse, PersonConnectionsResponse, PersonAutocompleteEntry, RoleLeaderboardResponse)
#   insights  groovemap-music/analytics-engine  insights/models.py + insights/insights.py @ d0f3bfc (the items/count and
#             statuses wrappers are built in insights.py). catalog-api forwards them unchanged.
# Errors are catalog-api's `{"error": ...}`. Move these shapes when either producer changes them.
CREDITS_PERSON = "Ann Other"
# A person whose name holds a slash, which catalog-api's `{name:path}` credits routes carry whole.
CREDITS_SLASHED_PERSON = "AC/DC"
CREDITS_PEOPLE: dict[str, dict[str, Any]] = {
    CREDITS_SLASHED_PERSON: {
        "profile": {
            "name": CREDITS_SLASHED_PERSON,
            "total_credits": 1,
            "categories": ["production"],
            "first_year": 1979,
            "last_year": 1979,
            "artist_id": None,
            "artist_name": None,
            "role_breakdown": [{"category": "production", "count": 1}],
        },
        "timeline": [{"year": 1979, "category": "production", "count": 1}],
        "credits": [
            {
                "release_id": "r3",
                "year": 1979,
                "title": "Highway to Hell",
                "artists": ["AC/DC"],
                "labels": ["Atlantic"],
                "role": "Producer",
                "category": "production",
            },
        ],
        "connections": [],
    },
    CREDITS_PERSON: {
        "profile": {
            "name": CREDITS_PERSON,
            "total_credits": 2,
            "categories": ["mastering", "production"],
            "first_year": 1997,
            "last_year": 2003,
            "artist_id": None,
            "artist_name": None,
            "role_breakdown": [{"category": "mastering", "count": 1}, {"category": "production", "count": 1}],
        },
        "timeline": [
            {"year": 1997, "category": "mastering", "count": 1},
            {"year": 2003, "category": "production", "count": 1},
        ],
        "credits": [
            {
                "release_id": "r1",
                "year": 1997,
                "title": "Placeholder Album",
                "artists": ["The Placeholder Band"],
                "labels": ["Placeholder Records"],
                "role": "Mastered By",
                "category": "mastering",
            },
            {
                "release_id": "r2",
                "year": 2003,
                "title": "Second Placeholder",
                "artists": ["The Placeholder Band"],
                "labels": ["Placeholder Records"],
                "role": "Producer",
                "category": "production",
            },
        ],
        "connections": [{"name": "Bo Another", "shared_count": 2, "second_hops": []}],
    },
    # The artist the Ask suggestions and the first-screen chip name: the catalog has credits for them.
    "Kraftwerk": {
        "profile": {
            "name": "Kraftwerk",
            "total_credits": 1,
            "categories": ["production"],
            "first_year": 1977,
            "last_year": 1977,
            "artist_id": None,
            "artist_name": None,
            "role_breakdown": [{"category": "production", "count": 1}],
        },
        "timeline": [{"year": 1977, "category": "production", "count": 1}],
        "credits": [
            {
                "release_id": "r4",
                "year": 1977,
                "title": "Trans-Europe Express",
                "artists": ["Kraftwerk"],
                "labels": ["Kling Klang"],
                "role": "Producer",
                "category": "production",
            },
        ],
        "connections": [],
    },
    "Bo Another": {
        "profile": {
            "name": "Bo Another",
            "total_credits": 0,
            "categories": [],
            "first_year": None,
            "last_year": None,
            "artist_id": None,
            "artist_name": None,
            "role_breakdown": [],
        },
        "timeline": [],
        "credits": [],
        "connections": [],
    },
}
CREDITS_LEADERBOARD = [
    {"name": CREDITS_PERSON, "credit_count": 2},
    {"name": "Bo Another", "credit_count": 1},
]

INSIGHTS_TOP_ARTISTS = [
    {"rank": 1, "artist_id": "1", "artist_name": "The Placeholder Band", "edge_count": 1200},
    {"rank": 2, "artist_id": "2", "artist_name": "Second Placeholder Act", "edge_count": 800},
]
INSIGHTS_THIS_MONTH = [
    {"master_id": "m1", "anniversary": 25, "title": "Placeholder Album", "artist_name": "The Placeholder Band", "release_year": 2001},
    {"master_id": "m2", "anniversary": 10, "title": "Second Placeholder", "artist_name": "Second Placeholder Act", "release_year": 2016},
]
INSIGHTS_COMPLETENESS = [
    {
        "entity_type": "releases",
        "total_count": 15000,
        "with_image": 9000,
        "with_year": 14000,
        "with_country": 13000,
        "with_genre": 14500,
        "completeness_pct": 89.5,
    },
    {"entity_type": "artists", "total_count": 8000, "with_image": 0, "with_year": 0, "with_country": 0, "with_genre": 0, "completeness_pct": None},
]
INSIGHTS_STATUSES = [{"insight_type": "top_artists", "status": "completed", "last_computed": "2026-12-01T00:00:00Z", "duration_ms": 1200}]
INSIGHTS_COMPUTED_AT = "2026-12-01T00:00:00Z"
INSIGHTS_LABELS = [
    {
        "rank": 1,
        "label_id": "1",
        "label_name": "Placeholder Records",
        "peak_decade": 1970,
        "first_year": 1960,
        "last_year": None,
        "still_active": True,
        "years_active": 66,
        "total_releases": 900,
        "is_placeholder": False,
    },
    {
        "rank": 2,
        "label_id": "0",
        "label_name": "Not On Label",
        "peak_decade": 2010,
        "first_year": 1950,
        "last_year": None,
        "still_active": True,
        "years_active": 76,
        "total_releases": 5000,
        "is_placeholder": True,
    },
    {
        "rank": 3,
        "label_id": "3",
        "label_name": "Second Imprint",
        "peak_decade": 1980,
        "first_year": 1970,
        "last_year": 2005,
        "still_active": False,
        "years_active": 35,
        "total_releases": 300,
        "is_placeholder": False,
    },
]
INSIGHTS_GENRE_TREND = [
    {"decade": 1980, "release_count": 100},
    {"decade": 1990, "release_count": 250},
    {"decade": 2000, "release_count": 400},
]


def create_test_app(*, serve_static: bool = True, accept_any_sign_in: bool = False) -> FastAPI:
    """Create the mock Catalog API, with the built page mounted at / unless the real app serves it.

    `accept_any_sign_in` is for `just demo` only: any non-empty email and password sign in. It is a
    parameter of this test module, set by the `--demo` command line and by nothing in the environment.
    The shipped application never imports this module, so it cannot reach that behaviour.
    """
    app = FastAPI(
        title="GrooveMap Graph Explorer Test",
        version="0.1.0",
        default_response_class=JSONResponse,
        lifespan=lifespan,
    )

    @app.get("/health")
    async def health_check() -> JSONResponse:
        return JSONResponse(
            content={
                "status": "healthy",
                "service": "graph-explorer",
                "timestamp": datetime.now(UTC).isoformat(),
            }
        )

    # ------------------------------------------------------------------ #
    # Auth endpoints
    # ------------------------------------------------------------------ #

    @app.post("/api/auth/register", status_code=201)
    async def auth_register(request: Request) -> JSONResponse:
        """Accept any well-formed registration request."""
        body = await request.json()
        if not body.get("email") or not body.get("password"):
            return JSONResponse(content={"error": "Invalid request"}, status_code=422)
        return JSONResponse(content={"message": "Registration processed"}, status_code=201)

    @app.post("/api/auth/login")
    async def auth_login(request: Request) -> JSONResponse:
        """Accept test@example.com / testpassword and reject everything else, or any pair in the demo."""
        body = await request.json()
        email = body.get("email", "")
        password = body.get("password", "")
        if (email == "test@example.com" and password == "testpassword") or (accept_any_sign_in and email and password):
            return JSONResponse(
                content={
                    "access_token": MOCK_TOKEN,
                    "token_type": "bearer",
                    "expires_in": 3600,
                }
            )
        return JSONResponse(content={"detail": "Invalid credentials"}, status_code=401)

    @app.post("/api/auth/logout")
    async def auth_logout(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Accept any Bearer token and confirm logout."""
        return JSONResponse(content={"logged_out": True})

    @app.get("/api/auth/me")
    async def auth_me(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return mock user for any Bearer token."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content=MOCK_USER)

    # ------------------------------------------------------------------ #
    # Discogs OAuth endpoints
    # ------------------------------------------------------------------ #

    @app.get("/api/oauth/authorize/discogs")
    async def oauth_authorize_discogs(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return a mock Discogs authorization URL."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(
            content={
                "authorize_url": "https://www.discogs.com/oauth/authorize?oauth_token=mock_token",
                "state": "mock-oauth-state-abc123",
                "expires_in": 3600,
            }
        )

    @app.post("/api/oauth/verify/discogs")
    async def oauth_verify_discogs(
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        """Accept verifier '12345678'; reject all others."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        body = await request.json()
        verifier = body.get("oauth_verifier", "")
        if verifier == "12345678":
            return JSONResponse(content={"connected": True, "discogs_username": "testuser", "discogs_user_id": "99999"})
        return JSONResponse(content={"detail": "Invalid verifier"}, status_code=400)

    @app.get("/api/oauth/status/discogs")
    async def oauth_status_discogs(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return disconnected status by default."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content={"connected": False})

    @app.delete("/api/oauth/revoke/discogs")
    async def oauth_revoke_discogs(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Confirm Discogs account disconnection."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content={"revoked": True})

    # ------------------------------------------------------------------ #
    # User data endpoints
    # ------------------------------------------------------------------ #

    @app.get("/api/user/collection")
    async def user_collection(
        authorization: str | None = Header(default=None),
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
    ) -> JSONResponse:
        """Return mock collection for any authenticated user."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content=MOCK_COLLECTION)

    @app.post("/api/user/copies/{copy_id}/observations")
    async def user_copy_observation(copy_id: str, request: Request, authorization: str | None = Header(default=None)) -> JSONResponse:
        """Accept one observation about an owned copy, echoing the copy it was recorded against."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        observation = await request.json()
        return JSONResponse(content={"id": "obs-1", "copy_id": copy_id, **observation}, status_code=201)

    @app.get("/api/user/wantlist")
    async def user_wantlist(
        authorization: str | None = Header(default=None),
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
    ) -> JSONResponse:
        """Return mock wantlist for any authenticated user."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content=MOCK_WANTLIST)

    @app.get("/api/user/recommendations")
    async def user_recommendations(
        authorization: str | None = Header(default=None),
        limit: int = Query(20, ge=1, le=100),
    ) -> JSONResponse:
        """Return mock recommendations for any authenticated user."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content=MOCK_RECOMMENDATIONS)

    @app.get("/api/user/collection/stats")
    async def user_collection_stats(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return mock collection stats for any authenticated user."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content=MOCK_COLLECTION_STATS)

    @app.get("/api/user/taste-projection")
    async def user_taste_projection(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return the synthetic taste projection for any authenticated user, never cached."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content=taste_projection_response(), headers={"Cache-Control": "no-store", "Vary": "Authorization"})

    @app.get("/api/user/status")
    async def user_release_status(
        ids: str = Query(...),
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        """Return empty ownership status (works for authenticated and anonymous users)."""
        release_ids = [rid.strip() for rid in ids.split(",") if rid.strip()]
        return JSONResponse(content={"status": {rid: {"in_collection": False, "in_wantlist": False} for rid in release_ids}})

    # ------------------------------------------------------------------ #
    # Search and the item-in-hand fit profile
    #
    # The fit route is authenticated the way the API authenticates it: the
    # profile is computed against the caller's own collection, so an anonymous
    # caller gets a 401 rather than somebody else's answer. Search is not.
    # ------------------------------------------------------------------ #

    @app.get("/api/search")
    async def search(
        q: str = Query(...),
        types: str = Query(""),
        country: list[str] = Query(default=[]),
        limit: int = Query(20, ge=1, le=100),
        offset: int = Query(0, ge=0),
    ) -> JSONResponse:
        """Return the one stub release, or nothing when the query does not name it.

        The `country` filter (ADR 0011) matches exactly as the catalog stores the
        value, the way the producer does, so a test that asks for a country the
        stub release was not issued in gets an empty page rather than a hit.
        """
        wanted = [t for t in types.split(",") if t]
        if wanted and "release" not in wanted:
            return JSONResponse(content={"results": [], "total": 0, "facets": {}, "pagination": {"limit": limit, "offset": offset}})
        matches = [r for r in MOCK_RELEASE_SEARCH["results"] if q.lower() in str(r["name"]).lower()]
        if {"master", "release"} <= set(wanted):
            matches += [r for r in MOCK_STRATA_SEARCH_HITS if q.lower() in str(r["name"]).lower()]
        wanted_countries = [c for c in country if c]
        if wanted_countries:
            matches = [r for r in matches if r.get("country") in wanted_countries]
        return JSONResponse(
            content={
                "results": matches,
                "total": len(matches),
                "facets": {"type": {"release": len(matches)}},
                "pagination": {"limit": limit, "offset": offset},
            }
        )

    @app.get("/api/lookup/{provider}/{value:path}")
    async def lookup_identifier(provider: str, value: str) -> JSONResponse:
        """Resolve one catalogue marking, normalizing it the way the producer does.

        The three namespaces normalize differently on purpose — a barcode is
        reduced to its digits, a catalogue number is upper-cased, a matrix keeps
        its case — because a browser test that types a barcode with its grouping
        spaces is testing that the explorer does not have to know that.
        """
        if provider not in MOCK_LOOKUP_PROVIDERS:
            valid = ", ".join(sorted(MOCK_LOOKUP_PROVIDERS))
            return JSONResponse(content={"error": f"Invalid provider: {provider}. Valid: {valid}"}, status_code=400)
        normalized = _normalize_identifier(provider, value)
        native_id = MOCK_LOOKUP_PROVIDERS[provider].get(normalized)
        if native_id is None:
            return JSONResponse(content={"error": f"No release found for {provider} '{value}'"}, status_code=404)
        return JSONResponse(
            content={
                "provider": provider,
                "value": value,
                "normalized": normalized,
                "gm_id": native_id,
                "releases": MOCK_LOOKUP_RELEASES,
            }
        )

    @app.get("/api/fit/release/{release_id}")
    async def release_fit(
        release_id: str,
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        """Return the stub fit profile, or the status the API would return."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        if release_id != MOCK_FIT_PROFILE["release"]["id"]:
            return JSONResponse(content={"error": f"Release '{release_id}' not found"}, status_code=404)
        return JSONResponse(content=fit_profile_response(authorization))

    # ------------------------------------------------------------------ #
    # Activity events
    #
    # POST is the route the browser calls. GET and DELETE are test affordances
    # on the same path — the browser never issues either, so the contract check
    # (which matches the /api literals in the JavaScript) is unaffected — that
    # let a browser test read back what the page recorded and start from empty.
    # The server is session-scoped, so a test that asserts on the whole log
    # clears it first.
    # ------------------------------------------------------------------ #

    recorded_events: list[dict[str, Any]] = []

    @app.post("/api/activity/events", status_code=202)
    async def activity_events(
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        """Record one outcome event; reject an anonymous caller the way the API does."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        body = await request.json()
        recorded_events.append(
            {
                "event_type": body.get("event_type"),
                "impression_id": body.get("impression_id"),
                "item_id": body.get("item_id"),
            }
        )
        return JSONResponse(content={"accepted": True}, status_code=202)

    @app.get("/_test/activity-events")
    async def activity_events_recorded() -> JSONResponse:
        """Return what the page has recorded so far (test affordance, outside /api so the real proxy never forwards it)."""
        return JSONResponse(content={"events": list(recorded_events)})

    @app.delete("/_test/activity-events")
    async def activity_events_reset() -> JSONResponse:
        """Drop the recorded log so one test does not read another's events."""
        recorded_events.clear()
        return JSONResponse(content={"events": []})

    # ------------------------------------------------------------------ #
    # Consent, export, and erasure endpoints
    # ------------------------------------------------------------------ #

    consent_state: dict[str, bool] = {"product_analytics": True, "model_training": False}

    @app.get("/api/user/consent")
    async def user_consent(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return both published purposes in vocabulary order."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(
            content={
                "purposes": [
                    {
                        "purpose": purpose,
                        "granted": granted,
                        "granted_at": "2026-01-01T00:00:00+00:00" if granted else None,
                        "revoked_at": None,
                    }
                    for purpose, granted in consent_state.items()
                ]
            }
        )

    @app.put("/api/user/consent/{purpose}")
    async def user_consent_set(
        purpose: str,
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        """Record the decision for one purpose and echo the stored state."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        if purpose not in consent_state:
            return JSONResponse(content={"detail": f"Unknown purpose {purpose!r}"}, status_code=422)
        body = await request.json()
        granted = bool(body.get("granted"))
        changed = consent_state[purpose] != granted
        consent_state[purpose] = granted
        return JSONResponse(content={"purpose": purpose, "granted": granted, "changed": changed})

    @app.get("/api/user/export")
    async def user_export(authorization: str | None = Header(default=None)) -> Response:
        """Return a short NDJSON body the browser downloads as a file."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        lines = [
            json.dumps({"kind": "user", "record": MOCK_USER}),
            json.dumps({"kind": "collection_item", "record": {"release_id": "10"}}),
        ]
        return Response(content="\n".join(lines) + "\n", media_type="application/x-ndjson")

    @app.post("/api/user/erasure", status_code=202)
    async def user_erasure(
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        """Accept the mock password; reject anything else the way the API does."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        body = await request.json()
        if body.get("password") != "testpassword":
            return JSONResponse(content={"detail": "Incorrect password"}, status_code=401)
        return JSONResponse(
            content={
                "erasure_id": "00000000-0000-0000-0000-0000000000ff",
                "events_deleted": 2,
                "impressions_deleted": 1,
                "incomplete": [],
            },
            status_code=202,
        )

    # ------------------------------------------------------------------ #
    # Sync endpoints
    # ------------------------------------------------------------------ #

    @app.post("/api/sync", status_code=202)
    async def trigger_sync(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Acknowledge a sync request."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content={"status": "started", "job_id": "mock-job-id-xyz"}, status_code=202)

    @app.get("/api/sync/status")
    async def sync_status(authorization: str | None = Header(default=None)) -> JSONResponse:
        """Return mock sync status."""
        if not authorization or not authorization.startswith("Bearer "):
            return JSONResponse(content={"detail": "Not authenticated"}, status_code=401)
        return JSONResponse(content={"status": "idle", "last_sync": None})

    # ------------------------------------------------------------------ #
    # Natural-language query endpoints
    # ------------------------------------------------------------------ #

    @app.get("/api/nlq/status")
    async def nlq_status(request: Request) -> JSONResponse:
        # Echoes what the real proxy forwarded, so an E2E test can prove a browser request passed through it.
        return JSONResponse(
            content={"enabled": True},
            headers={"x-mock-forwarded-for": request.headers.get("x-forwarded-for", "")},
        )

    @app.get("/api/nlq/suggestions")
    async def nlq_suggestions() -> JSONResponse:
        return JSONResponse(content={"suggestions": []})

    @app.post("/api/nlq/query")
    async def nlq_query(request: Request) -> Response:
        query = (await request.json()).get("query", "")
        actions = [
            {
                "type": "seed_graph",
                "entities": [{"name": "Kraftwerk", "entity_type": "artist"}, {"name": "Kling Klang", "entity_type": "label"}],
                "replace": True,
            }
        ]
        if "biggest labels" in query.lower():
            actions.insert(0, {"type": "switch_pane", "pane": "insights"})
        if "unknown credits" in query.lower():
            # A person the catalog has no credits for: the credits route answers 404.
            actions = [{"type": "show_credits", "name": "Nobody Known", "entity_type": "artist"}]
        if "every action" in query.lower():
            # The seven actions the 2026-12-14 ship-readiness judge sent (gm-graph-explorer-nufl).
            actions = [
                {"type": "set_trend_range", "from": "1980", "to": "1990"},
                {"type": "filter_graph", "by": "year", "value": "1990"},
                {"type": "find_path", "from": "Kraftwerk", "to": "Daft Punk", "from_type": "artist", "to_type": "artist"},
                {"type": "show_credits", "name": "Kraftwerk", "entity_type": "artist"},
                {"type": "highlight_path", "nodes": ["Radiohead"]},
                {"type": "open_insight_tile", "tile_id": "top-artists"},
                {"type": "suggest_followups", "queries": ["Who produced Autobahn?"]},
            ]
        payload = json.dumps({"actions": actions})
        result = json.dumps({"summary": "Mock graph answer", "entities": [], "actions": actions})
        if "slow stream" in query.lower():
            # Three events with a gap between them: the proxy has to forward each as it arrives.
            async def slow_events() -> AsyncGenerator[str]:
                yield f"event: actions\ndata: {payload}\n\n"
                await asyncio.sleep(0.4)
                yield "event: progress\ndata: {}\n\n"
                await asyncio.sleep(0.4)
                yield f"event: result\ndata: {result}\n\n"

            return StreamingResponse(slow_events(), media_type="text/event-stream")
        body = f"event: actions\ndata: {payload}\n\nevent: result\ndata: {result}\n\n"
        return Response(content=body, media_type="text/event-stream")

    # ------------------------------------------------------------------ #
    # Existing explore/graph endpoints
    # ------------------------------------------------------------------ #

    @app.get("/api/autocomplete")
    async def autocomplete(
        q: str = Query(..., min_length=2),
        type: str = Query("artist"),
        limit: int = Query(10, ge=1, le=50),
    ) -> JSONResponse:
        entity_type = type.lower()
        results = MOCK_AUTOCOMPLETE_RESULTS.get(entity_type, [])
        filtered = [r for r in results if q.lower() in r["name"].lower()][:limit]
        return JSONResponse(content={"results": filtered})

    @app.get("/api/explore")
    async def explore(
        name: str = Query(...),
        type: str = Query("artist"),
        id: str | None = Query(None),
    ) -> JSONResponse:
        entity_type = type.lower()
        result = MOCK_EXPLORE_RESULTS.get(entity_type)
        if entity_type == "artist":
            result = MOCK_STRATA_ARTISTS.get(name.lower(), result)
        result = MOCK_EXAMPLE_ENTITIES.get((entity_type, name.lower()), result)
        if entity_type == "label" and name == MOCK_SHARED_LABEL_NAME:
            if id is None:
                return _shared_label_ambiguous()
            result = MOCK_SHARED_LABEL_EXPLORE.get(id)
        if not result:
            return JSONResponse(content={"error": "Not found"}, status_code=404)

        categories_by_type = {
            "artist": [
                ("releases", "Releases", "release_count"),
                ("labels", "Labels", "label_count"),
                ("aliases", "Aliases & Members", "alias_count"),
            ],
            "genre": [
                ("releases", "Releases", "release_count"),
                ("artists", "Artists", "artist_count"),
                ("labels", "Labels", "label_count"),
                ("styles", "Styles", "style_count"),
            ],
            "label": [("releases", "Releases", "release_count"), ("artists", "Artists", "artist_count"), ("genres", "Genres", "genre_count")],
        }
        categories = [
            {"id": f"cat-{category}", "name": label, "category": category, "count": result.get(count_key, 0)}
            for category, label, count_key in categories_by_type.get(entity_type, [])
        ]
        return JSONResponse(
            content={
                "center": {"id": str(result["id"]), "name": result["name"], "type": entity_type},
                "categories": categories,
            }
        )

    @app.get("/api/path")
    async def find_path(
        from_name: str = Query(...),
        from_type: str = Query("artist"),
        to_name: str = Query(...),
        to_type: str = Query("artist"),
        max_depth: int = Query(10, ge=1, le=15),
        from_id: str | None = Query(None),
        to_id: str | None = Query(None),
    ) -> JSONResponse:
        # As the producer does: a bare shared label name is a 409 with the candidates, and a label id picks one.
        ends = []
        for name, entity_type, label_id in ((from_name, from_type.lower(), from_id), (to_name, to_type.lower(), to_id)):
            if entity_type == "label" and name == MOCK_SHARED_LABEL_NAME:
                if label_id is None:
                    return _shared_label_ambiguous()
                if label_id not in MOCK_SHARED_LABEL_EXPLORE:
                    return JSONResponse(content={"error": "Label not found"}, status_code=404)
                ends.append({"id": label_id, "name": name, "type": entity_type})
            else:
                ends.append({"id": name, "name": name, "type": entity_type})
        return JSONResponse(
            content={
                "found": True,
                "length": 1,
                "path": [ends[0], {**ends[1], "rel": "RELEASED_ON"}],
            }
        )

    @app.get("/api/explore/year-range")
    async def explore_year_range() -> JSONResponse:
        return JSONResponse(content=MOCK_YEAR_RANGE)

    @app.get("/api/explore/strata")
    async def explore_strata(
        artist_id: str = Query(..., min_length=1),
        focus: str | None = Query(None),
        page: int = Query(0, ge=0),
        authorization: str | None = Header(default=None),
    ) -> JSONResponse:
        signed_in = bool(authorization and authorization.startswith("Bearer "))
        status, body = strata_response(artist_id, focus, page, signed_in)
        return JSONResponse(content=body, status_code=status)

    @app.get("/api/insights/style-atlas")
    async def insights_style_atlas() -> JSONResponse:
        return JSONResponse(content=style_atlas_response())

    @app.get("/api/insights/style-atlas/cotags")
    async def insights_style_atlas_cotags(style: str = Query(..., min_length=1)) -> JSONResponse:
        if style == FAILING_COTAGS_STYLE:
            return JSONResponse(content={"error": "Insights service unavailable"}, status_code=503)
        return JSONResponse(content=STYLE_COTAGS.get(style, []))

    # ------------------------------------------------------------------ #
    # Credits and Insights (shapes: contracts/catalog-api/graph-explorer/v1, as explore/static/js reads them)
    # ------------------------------------------------------------------ #

    @app.get("/api/credits/autocomplete")
    async def credits_autocomplete(q: str = Query(..., min_length=2), limit: int = Query(10, ge=1, le=50)) -> JSONResponse:
        found = [{"name": name, "score": 1.0} for name in CREDITS_PEOPLE if q.lower() in name.lower()][:limit]
        return JSONResponse(content={"results": found})

    @app.get("/api/credits/person/{name:path}/profile")
    async def credits_profile(name: str) -> JSONResponse:
        if name not in CREDITS_PEOPLE:
            return JSONResponse(content={"error": f"Person '{name}' not found"}, status_code=404)
        return JSONResponse(content=CREDITS_PEOPLE[name]["profile"])

    @app.get("/api/credits/person/{name:path}/timeline")
    async def credits_timeline(name: str) -> JSONResponse:
        if name not in CREDITS_PEOPLE:
            return JSONResponse(content={"error": f"Person '{name}' not found"}, status_code=404)
        return JSONResponse(content={"name": name, "timeline": CREDITS_PEOPLE[name]["timeline"]})

    @app.get("/api/credits/person/{name:path}")
    async def credits_person(name: str, limit: int = Query(500, ge=1, le=500), offset: int = Query(0, ge=0)) -> JSONResponse:
        if name not in CREDITS_PEOPLE:
            return JSONResponse(content={"error": f"Person '{name}' not found"}, status_code=404)
        credits = CREDITS_PEOPLE[name]["credits"]
        page_rows = credits[offset : offset + limit]
        return JSONResponse(
            content={
                "name": name,
                "credits": page_rows,
                "total_credits": len(credits),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(page_rows) < len(credits),
            },
        )

    @app.get("/api/credits/connections/{name}")
    async def credits_connections(name: str, depth: int = Query(1, ge=1, le=3), limit: int = Query(30, ge=1, le=100)) -> JSONResponse:
        if name not in CREDITS_PEOPLE:
            return JSONResponse(content={"error": f"Person '{name}' not found"}, status_code=404)
        return JSONResponse(content={"name": name, "connections": CREDITS_PEOPLE[name]["connections"][:limit]})

    @app.get("/api/credits/role/{role}/top")
    async def credits_role_top(role: str, limit: int = Query(20, ge=1, le=100)) -> JSONResponse:
        return JSONResponse(content={"category": role, "entries": CREDITS_LEADERBOARD[:limit]})

    @app.get("/api/insights/top-artists")
    async def insights_top_artists(limit: int = Query(10, ge=1, le=100)) -> JSONResponse:
        return JSONResponse(
            content={
                "metric": "centrality",
                "computed_at": INSIGHTS_COMPUTED_AT,
                "items": INSIGHTS_TOP_ARTISTS[:limit],
                "count": min(limit, len(INSIGHTS_TOP_ARTISTS)),
            }
        )

    @app.get("/api/insights/this-month")
    async def insights_this_month() -> JSONResponse:
        return JSONResponse(
            content={"month": 12, "year": 2026, "computed_at": INSIGHTS_COMPUTED_AT, "items": INSIGHTS_THIS_MONTH, "count": len(INSIGHTS_THIS_MONTH)}
        )

    @app.get("/api/insights/data-completeness")
    async def insights_data_completeness() -> JSONResponse:
        return JSONResponse(content={"computed_at": INSIGHTS_COMPUTED_AT, "items": INSIGHTS_COMPLETENESS, "count": len(INSIGHTS_COMPLETENESS)})

    @app.get("/api/insights/status")
    async def insights_status() -> JSONResponse:
        return JSONResponse(content={"statuses": INSIGHTS_STATUSES})

    @app.get("/api/insights/label-longevity")
    async def insights_label_longevity(
        limit: int = Query(20, ge=1, le=200),
        include_placeholders: bool = Query(False),
    ) -> JSONResponse:
        items = [row for row in INSIGHTS_LABELS if include_placeholders or not row["is_placeholder"]][:limit]
        return JSONResponse(content={"computed_at": INSIGHTS_COMPUTED_AT, "items": items, "count": len(items)})

    @app.get("/api/insights/genre-trends")
    async def insights_genre_trends(genre: str = Query(..., min_length=1)) -> JSONResponse:
        return JSONResponse(content={"genre": genre, "trends": INSIGHTS_GENRE_TREND, "peak_decade": 2000, "computed_at": INSIGHTS_COMPUTED_AT})

    @app.get("/api/expand")
    async def expand(
        node_id: str = Query(...),
        type: str = Query(...),
        category: str = Query(...),
        limit: int = Query(50, ge=1, le=200),
        id: str | None = Query(None),
    ) -> JSONResponse:
        if type.lower() == "label" and node_id == MOCK_SHARED_LABEL_NAME:
            if id is None:
                return _shared_label_ambiguous()
            return JSONResponse(content={"children": MOCK_SHARED_LABEL_RELEASES.get(id, [])})
        return JSONResponse(
            content={
                "children": [
                    {"id": "10", "name": "OK Computer", "type": "release"},
                    {"id": "11", "name": "Kid A", "type": "release"},
                ]
            }
        )

    @app.get("/api/node/{node_id:path}")
    async def get_node_details(
        node_id: str,
        type: str = Query("artist"),
    ) -> JSONResponse:
        if (node_id, type) in MOCK_SLASH_NAMED_NODES:
            return JSONResponse(content=MOCK_SLASH_NAMED_NODES[node_id, type])
        named = MOCK_EXAMPLE_ENTITIES.get((type.lower(), node_id.lower()))
        details: dict[str, Any] = {
            "id": node_id,
            "name": named["name"] if named else "Radiohead",
            "genres": ["Rock", "Electronic"],
            "styles": ["Alternative Rock", "Art Rock"],
            "release_count": 42,
            "groups": [],
        }
        if type == "release":
            # ADR 0011: the three keys are additive and always present on a
            # release, so the explorer renders "nothing recorded" rather than
            # branching on whether the producer sent them.
            details.update(
                {
                    "name": "Never Gonna Give You Up",
                    "year": 1987,
                    "country": "UK",
                    "identifiers": MOCK_RELEASE_IDENTIFIERS,
                    "companies": MOCK_RELEASE_COMPANIES,
                }
            )
        return JSONResponse(content=details)

    @app.get("/api/trends")
    async def get_trends(
        name: str = Query(...),
        type: str = Query("artist"),
        id: str | None = Query(None),
    ) -> JSONResponse:
        if type.lower() == "label":
            if id is not None:
                return JSONResponse(content={"name": name, "type": "label", "data": MOCK_LABEL_TRENDS.get(id, [])})
            if name == MOCK_SHARED_LABEL_NAME:
                candidates = [{"id": row["id"], "name": row["name"]} for row in MOCK_AUTOCOMPLETE_RESULTS["label"] if row["name"] == name]
                return JSONResponse(
                    content={
                        "error": f"Label name '{name}' is ambiguous: {len(candidates)} labels share it. Retry with id=<label id>.",
                        "candidates": candidates,
                    },
                    status_code=409,
                )
        return JSONResponse(
            content={
                "name": name,
                "type": type.lower(),
                "data": [
                    {"year": 1993, "count": 1},
                    {"year": 1995, "count": 2},
                    {"year": 1997, "count": 1},
                    {"year": 2000, "count": 1},
                    {"year": 2003, "count": 1},
                ],
            }
        )

    @app.get("/api/collaborators/{artist_id:path}")
    async def get_collaborators(
        artist_id: str,
        limit: int = Query(20, ge=1, le=100),
    ) -> JSONResponse:
        return JSONResponse(
            content={
                "artist_id": artist_id,
                "artist_name": "Radiohead",
                "collaborators": [
                    {
                        "artist_id": "456",
                        "artist_name": "Thom Yorke",
                        "release_count": 5,
                        "first_year": 1993,
                        "last_year": 2011,
                        "yearly_counts": [
                            {"year": 1993, "count": 1},
                            {"year": 1997, "count": 2},
                            {"year": 2011, "count": 2},
                        ],
                    },
                    {
                        "artist_id": "789",
                        "artist_name": "Jonny Greenwood",
                        "release_count": 3,
                        "first_year": 1995,
                        "last_year": 2007,
                        "yearly_counts": [
                            {"year": 1995, "count": 1},
                            {"year": 2007, "count": 2},
                        ],
                    },
                ],
                "total": 2,
            }
        )

    @app.get("/api/genre-tree")
    async def genre_tree() -> JSONResponse:
        return JSONResponse(
            content={
                "genres": [
                    {
                        "name": "Rock",
                        "release_count": 98000,
                        "styles": [
                            {"name": "Alternative Rock", "release_count": 15000},
                            {"name": "Punk", "release_count": 9500},
                        ],
                    },
                    {
                        "name": "Electronic",
                        "release_count": 75000,
                        "styles": [
                            {"name": "House", "release_count": 20000},
                            {"name": "Techno", "release_count": 18000},
                        ],
                    },
                ]
            }
        )

    if serve_static:
        # The demo serves the page itself. The E2E session does not: there explore.explore:app serves it
        # and proxies /api/* to this mock, so every browser request passes through the real proxy.
        static_dir = Path(__file__).parent.parent / "explore" / "static"
        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="static")

    return app


def create_catalog_app() -> FastAPI:
    """The mock Catalog API alone: the upstream the real app proxies to in the E2E session."""
    return create_test_app(serve_static=False)


def create_demo_catalog_app() -> FastAPI:
    """The mock Catalog API for `just demo`: the same routes, and any email and password sign in."""
    return create_test_app(serve_static=False, accept_any_sign_in=True)


def serve(listener_fd: int, *, demo_catalog: bool = False) -> None:
    """Serve the mock Catalog API on a listening socket the caller bound and passed down."""
    factory = create_demo_catalog_app if demo_catalog else create_catalog_app
    config = uvicorn.Config(factory, log_level="warning", access_log=False, factory=True)
    uvicorn.Server(config).run(sockets=[socket.socket(fileno=listener_fd)])


DEMO_HOST = "127.0.0.1"
DEFAULT_DEMO_PORT = 8006


def demo(port: int = DEFAULT_DEMO_PORT) -> None:
    """Serve the real application and its proxy on loopback, in front of the mock catalog on loopback.

    The browser talks to `explore.explore:app` as in production (security headers, filled link-preview
    tags, the contract-checked proxy). That app's upstream is the mock catalog on another loopback
    port, so no request leaves the machine.
    """
    # SIGTERM's default action ends the process at once, skipping the cleanup below and leaving both
    # servers running. Raise KeyboardInterrupt for it instead, so it takes the Ctrl-C path. This is
    # installed before the first child starts, and both children are started inside the try, each
    # recorded as soon as Popen returns, so a signal between the two starts still stops the first.
    previous_handler = signal.signal(signal.SIGTERM, signal.default_int_handler)
    children: list[subprocess.Popen[bytes]] = []
    try:
        with socket.create_server((DEMO_HOST, 0)) as catalog, socket.create_server((DEMO_HOST, port)) as app:
            catalog_url = f"http://{DEMO_HOST}:{catalog.getsockname()[1]}"
            app_url = f"http://{DEMO_HOST}:{app.getsockname()[1]}"
            children.append(
                subprocess.Popen(  # noqa: S603
                    [sys.executable, "-m", "tests.explore_test_app", "--demo-catalog", str(catalog.fileno())],
                    pass_fds=(catalog.fileno(),),
                )
            )
            environment = {**os.environ, "API_BASE_URL": catalog_url, "PUBLIC_URL": app_url, "HEALTH_PORT": "0"}
            children.append(
                subprocess.Popen(  # noqa: S603
                    [sys.executable, "-m", "uvicorn", "explore.explore:app", "--fd", str(app.fileno()), "--log-level", "warning"],
                    pass_fds=(app.fileno(),),
                    env=environment,
                )
            )
        print(f"GrooveMap Graph Explorer demo (real app and proxy, mock catalog data, any sign-in): {app_url}", flush=True)
        children[-1].wait()
    except KeyboardInterrupt:
        pass
    finally:
        # A second SIGTERM while stopping the children would skip the rest, so ignore it until they are
        # gone. Each wait is limited to 5 s and then killed.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        for process in reversed(children):
            process.terminate()
        for process in reversed(children):
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        signal.signal(signal.SIGTERM, previous_handler)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--demo"]:
        demo(int(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_DEMO_PORT)
    elif sys.argv[1:2] == ["--demo-catalog"]:
        serve(int(sys.argv[2]), demo_catalog=True)
    else:
        serve(int(sys.argv[1]))
