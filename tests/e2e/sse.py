"""Reassemble server-sent events from the chunks a fetch reader happened to return.

A reader may split a stream anywhere: inside an event name, inside a data line, between the two
newlines that end a frame. An event has arrived when the chunk holding its terminating blank line
has, so its arrival time is that chunk's time.
"""

from __future__ import annotations

from typing import TypedDict


class Chunk(TypedDict):
    at: float
    text: str


class Event(TypedDict):
    event: str
    data: str
    at: float


def complete_events(chunks: list[Chunk]) -> list[Event]:
    """Return each complete event with the time of the chunk that completed it; drop a partial tail."""
    events: list[Event] = []
    buffer = ""
    for chunk in chunks:
        buffer += chunk["text"]
        while "\n\n" in buffer:
            frame, buffer = buffer.split("\n\n", 1)
            name = ""
            data: list[str] = []
            for line in frame.split("\n"):
                if line.startswith("event: "):
                    name = line[7:].strip()
                elif line.startswith("data: "):
                    data.append(line[6:])
            events.append({"event": name, "data": "\n".join(data), "at": chunk["at"]})
    return events
