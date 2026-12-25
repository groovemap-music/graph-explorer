#!/usr/bin/env python3
"""Verify that every groovemap-music/automation pin in .github/workflows is the release it names.

A pin is `uses: groovemap-music/automation/.github/workflows/<file>@<40 lowercase hex> # vX.Y.Z`.
The SHA must be the commit that tag peels to in groovemap-music/automation itself. The SHA is never
resolved on its own, because GitHub also resolves commits that only exist in forks.

Parsing fails closed. Any line naming groovemap-music/automation (in any case) that is not exactly
the pin shape is an error, and so is anything that could hide a reference from line matching:
a backslash, a carriage return or other control character, other Unicode line separators, and
quoted, flow, anchored or otherwise non-plain `uses:` syntax.

Standard library only, so it runs on the runner's preinstalled python3 and on macOS.

    verify-automation-pin.py                 parse, then verify every pin against the remote tags
    verify-automation-pin.py --offline       parse only (no network)
    verify-automation-pin.py --print-sha reusable-ci.yml
                                             also print that workflow's pinned SHA on stdout
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path


REPOSITORY = "groovemap-music/automation"
REMOTE = f"https://github.com/{REPOSITORY}.git"
SHA = r"[0-9a-f]{40}"
VERSION = r"v[0-9]+\.[0-9]+\.[0-9]+"
PIN_LINE = re.compile(
    rf"[ \t]*(?:-[ \t]+)?uses:[ \t]+{re.escape(REPOSITORY)}/\.github/workflows/(?P<workflow>[A-Za-z0-9._-]+\.ya?ml)@(?P<sha>{SHA}) # (?P<tag>{VERSION})"
)
NAMES_AUTOMATION = re.compile(re.escape(REPOSITORY), re.IGNORECASE)
# A `uses` key in any spelling: bare, quoted, in a flow mapping, after an anchor or a `?` key.
USES_KEY = re.compile(r"(?:^|[^A-Za-z0-9_-])[\"']?uses[\"']?[ \t]*:", re.IGNORECASE)
PLAIN_USES = re.compile(r"[ \t]*(?:-[ \t]+)?uses:[ \t]+[A-Za-z0-9./_-][^ \t]*(?:[ \t]+#.*)?")
LS_REMOTE_LINE = re.compile(rf"(?P<sha>{SHA})\t(?P<ref>[^\t]+)")
# Characters that can end a line or hide text: everything below space except tab and newline,
# DEL, the C1 controls (NEL is a YAML line break) and the Unicode line/paragraph separators.
FORBIDDEN = re.compile("[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\\\\]")


class PinError(Exception):
    """A pin, or a workflow file, that cannot be trusted."""


def parse_workflow(name: str, text: str) -> list[tuple[str, str, str, str]]:
    """Return (file, workflow, sha, tag) for each automation pin, or raise PinError."""
    found = FORBIDDEN.search(text)
    if found:
        raise PinError(
            f"{name}: forbidden character {found.group()!r} (backslashes, carriage returns and other control or line-separator characters are rejected)"
        )
    pins: list[tuple[str, str, str, str]] = []
    for number, line in enumerate(text.split("\n"), start=1):
        where = f"{name}:{number}"
        if NAMES_AUTOMATION.search(line):
            match = PIN_LINE.fullmatch(line)
            if match is None:
                raise PinError(
                    f"{where}: a line naming {REPOSITORY} must be exactly 'uses: {REPOSITORY}/.github/workflows/<file>@<40 lowercase hex> # vX.Y.Z': {line!r}"
                )
            pins.append((name, match["workflow"], match["sha"], match["tag"]))
        elif USES_KEY.search(line) and not line.lstrip(" \t").startswith("#") and PLAIN_USES.fullmatch(line) is None:
            raise PinError(f"{where}: quoted, flow, anchored or multi-line 'uses:' syntax is rejected: {line!r}")
        elif line.lstrip(" \t").startswith("?"):
            raise PinError(f"{where}: complex mapping keys are rejected: {line!r}")
    return pins


def collect_pins(workflows: Path) -> list[tuple[str, str, str, str]]:
    files = sorted([*workflows.glob("*.yml"), *workflows.glob("*.yaml")])
    pins: list[tuple[str, str, str, str]] = []
    for path in files:
        pins.extend(parse_workflow(path.name, path.read_bytes().decode("utf-8", errors="strict")))
    if not pins:
        raise PinError(f"no {REPOSITORY} pin found in {workflows}")
    return pins


def peeled_commit(tag: str, output: str) -> str:
    """Return the commit a tag peels to from recorded `git ls-remote` output, or raise PinError."""
    direct, peeled = f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}"
    refs: dict[str, str] = {}
    for line in output.split("\n"):
        if not line:
            continue
        match = LS_REMOTE_LINE.fullmatch(line)
        if match is None or match["ref"] not in (direct, peeled) or match["ref"] in refs:
            raise PinError(f"unexpected ls-remote line for {tag}: {line!r}")
        refs[match["ref"]] = match["sha"]
    if direct not in refs:
        raise PinError(f"tag {tag} does not exist in {REPOSITORY}")
    # Annotated tags list the tag object on the direct line and the commit on the peeled line.
    return refs.get(peeled, refs[direct])


def verify_pin(sha: str, tag: str, output: str) -> None:
    commit = peeled_commit(tag, output)
    if commit != sha:
        raise PinError(f"pin {sha} is not {tag} of {REPOSITORY}: that tag peels to {commit}")


def ls_remote(tag: str) -> str:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    result = subprocess.run(  # noqa: S603 - fixed git invocation against the automation repository only
        ["git", "ls-remote", REMOTE, f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}"],  # noqa: S607 - trusted PATH
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
        env=env,
    )
    if result.returncode != 0:
        raise PinError(f"git ls-remote {REMOTE} failed: {result.stderr.strip()}")
    return result.stdout


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--workflows", type=Path, default=Path(__file__).resolve().parents[1] / ".github/workflows")
    parser.add_argument("--offline", action="store_true", help="parse the pins but do not contact the remote")
    parser.add_argument("--print-sha", metavar="WORKFLOW", help="print the SHA pinned for this reusable workflow file")
    args = parser.parse_args(argv)
    try:
        pins = collect_pins(args.workflows)
        if not args.offline:
            for sha, tag in sorted({(sha, tag) for _, _, sha, tag in pins}):
                verify_pin(sha, tag, ls_remote(tag))
                print(f"verified {sha} # {tag}", file=sys.stderr)
        selected = None
        if args.print_sha:
            shas = {sha for _, workflow, sha, _ in pins if workflow == args.print_sha}
            if len(shas) != 1:
                raise PinError(f"{args.print_sha} must be pinned to exactly one commit, found {len(shas)}")
            selected = shas.pop()
    except (PinError, UnicodeDecodeError, OSError, subprocess.SubprocessError) as error:
        print(f"ERROR {error}", file=sys.stderr)
        return 2
    if selected:
        print(selected)
    elif args.offline:
        print(f"{len(pins)} {REPOSITORY} pin(s) well-formed", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
