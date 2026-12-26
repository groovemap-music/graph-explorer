"""The browser stream test measures events, so the event reassembly must not depend on the splits."""

from __future__ import annotations

import itertools

import pytest

from tests.e2e.sse import Chunk, complete_events


STREAM = 'event: actions\ndata: {"a": "é音"}\n\nevent: progress\ndata: {}\n\nevent: result\ndata: {"r": 1}\n\n'
EXPECTED = [("actions", '{"a": "é音"}'), ("progress", "{}"), ("result", '{"r": 1}')]


def _split(text: str, cuts: list[int]) -> list[Chunk]:
    edges = [0, *cuts, len(text)]
    return [{"at": float(i), "text": text[a:b]} for i, (a, b) in enumerate(itertools.pairwise(edges))]


def _pairs(chunks: list[Chunk]) -> list[tuple[str, str]]:
    return [(e["event"], e["data"]) for e in complete_events(chunks)]


@pytest.mark.parametrize("cut", range(1, len(STREAM)))
def test_one_split_anywhere_yields_the_same_events(cut: int) -> None:
    assert _pairs(_split(STREAM, [cut])) == EXPECTED


def test_split_inside_an_event_name_a_data_line_and_between_the_newlines() -> None:
    for marker in ("event: ac", '"a": ', "}\n"):
        cut = STREAM.index(marker) + len(marker) - (1 if marker == "}\n" else 0)
        assert _pairs(_split(STREAM, [cut])) == EXPECTED


def test_every_character_alone_yields_the_same_events() -> None:
    assert _pairs(_split(STREAM, list(range(1, len(STREAM))))) == EXPECTED


def test_an_event_arrives_with_the_chunk_that_completes_it() -> None:
    cut = STREAM.index("\n\nevent: progress") + 1  # between the two newlines of the first frame
    events = complete_events(_split(STREAM, [cut]))
    assert [e["at"] for e in events] == [1.0, 1.0, 1.0]  # all later frames sit in chunk 1 too
    first = STREAM.index("\n\n") + 2
    events = complete_events(_split(STREAM, [first - 1, first, len(STREAM) - 3]))
    assert [e["at"] for e in events] == [1.0, 2.0, 3.0]


def test_a_partial_tail_is_not_an_event() -> None:
    assert _pairs(_split(STREAM[:-1], [10])) == EXPECTED[:2]
