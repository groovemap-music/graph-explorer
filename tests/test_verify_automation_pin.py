"""The automation pin verifier, run on recorded `git ls-remote` output and workflow text, with no network."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("verify_automation_pin", ROOT / "scripts/verify-automation-pin.py")
assert _spec is not None
assert _spec.loader is not None
pin = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pin)

COMMIT = "8e00573c94eac5e4f9a5cad6b989b51f6572fde5"
TAG_OBJECT = "1127a8f8" + "0" * 32
FORK_COMMIT = "f" * 40
USES = f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0"
ANNOTATED = f"{TAG_OBJECT}\trefs/tags/v0.1.0\n{COMMIT}\trefs/tags/v0.1.0^{{}}\n"
LIGHTWEIGHT = f"{COMMIT}\trefs/tags/v0.1.0\n"


def workflow(uses: str = USES) -> str:
    return f"name: CI\njobs:\n  required:\n{uses}\n    with:\n      runner: ubuntu-24.04\n"


class TestTagVerification:
    def test_annotated_tag_matches_the_peeled_commit(self) -> None:
        pin.verify_pin(COMMIT, "v0.1.0", ANNOTATED)

    def test_lightweight_tag_matches_the_direct_line(self) -> None:
        pin.verify_pin(COMMIT, "v0.1.0", LIGHTWEIGHT)

    def test_annotated_tag_object_is_not_the_commit(self) -> None:
        with pytest.raises(pin.PinError, match="peels to"):
            pin.verify_pin(TAG_OBJECT, "v0.1.0", ANNOTATED)

    def test_mismatched_sha_is_refused(self) -> None:
        with pytest.raises(pin.PinError, match="peels to"):
            pin.verify_pin(FORK_COMMIT, "v0.1.0", ANNOTATED)

    def test_missing_tag_is_refused(self) -> None:
        with pytest.raises(pin.PinError, match="does not exist"):
            pin.verify_pin(COMMIT, "v0.1.0", "")

    def test_only_a_peeled_line_is_not_a_tag(self) -> None:
        with pytest.raises(pin.PinError, match="does not exist"):
            pin.verify_pin(COMMIT, "v0.1.0", f"{COMMIT}\trefs/tags/v0.1.0^{{}}\n")

    @pytest.mark.parametrize(
        "output",
        [
            f"{COMMIT}\trefs/heads/refs/tags/v0.1.0\n",
            f"{COMMIT}\trefs/tags/v0.1.0\n{FORK_COMMIT}\trefs/tags/v0.1.0\n",
            f"{COMMIT}\trefs/tags/v0.1.1\n",
            f"{COMMIT.upper()}\trefs/tags/v0.1.0\n",
            f"{COMMIT} refs/tags/v0.1.0\n",
            "garbage\n",
        ],
        ids=["other-ref", "duplicate", "other-tag", "uppercase-sha", "no-tab", "garbage"],
    )
    def test_unexpected_output_fails_closed(self, output: str) -> None:
        with pytest.raises(pin.PinError):
            pin.verify_pin(COMMIT, "v0.1.0", output)


class TestParsing:
    def test_accepts_the_pin_shape(self) -> None:
        assert pin.parse_workflow("ci.yml", workflow()) == [("ci.yml", "reusable-ci.yml", COMMIT, "v0.1.0")]

    def test_accepts_a_list_item_use(self) -> None:
        assert len(pin.parse_workflow("ci.yml", workflow(USES.replace("    uses:", "    - uses:")))) == 1

    def test_ignores_other_actions(self) -> None:
        text = workflow() + "      - uses: actions/checkout@" + "a" * 40 + " # v7.0.1\n      - uses: ./local\n"
        assert len(pin.parse_workflow("ci.yml", text)) == 1

    @pytest.mark.parametrize(
        "line",
        [
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT}",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT}  # v0.1.0",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} #v0.1.0",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0 ",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0 extra",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT.upper()} # v0.1.0",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT[:39]} # v0.1.0",
            "    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@main # v0.1.0",
            f"    uses: GrooveMap-Music/Automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0",
            f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v\u0660.\u0661.\u0660",
            f"    uses: groovemap-music/automation/.github/actions/x@{COMMIT} # v0.1.0",
            f"    uses:\tgroovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0".replace("\t", "\u00a0"),
            f'    uses: "groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0"',
            f"    uses: 'groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT}' # v0.1.0",
            f"    uses: &pin groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0",
            f"    {{uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0}}",
            f'    "uses": groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0',
            f"    ? uses\n    : groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0",
            f"    uses: >-\n      groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0",
            f"    uses: x\n      groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0",
            f"    # uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT} # v0.1.0",
            f"    run: echo groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT}",
        ],
        ids=lambda line: line.replace(COMMIT, "SHA")[:70].replace("\n", "|"),
    )
    def test_anything_naming_automation_but_not_the_pin_shape_is_an_error(self, line: str) -> None:
        with pytest.raises(pin.PinError):
            pin.parse_workflow("ci.yml", workflow(line))

    @pytest.mark.parametrize(
        "line",
        [
            '    "uses": actions/checkout@' + "a" * 40,
            "    'uses': actions/checkout@" + "a" * 40,
            '    uses: "actions/checkout@' + "a" * 40 + '"',
            "    uses: &x actions/checkout@" + "a" * 40,
            "    uses: *x",
            "    uses: !!str actions/checkout",
            "    uses: |\n      actions/checkout",
            "    uses:\n      actions/checkout",
            "    { uses: actions/checkout@" + "a" * 40 + " }",
            "    - {uses: actions/checkout@" + "a" * 40 + "}",
            "    ? uses",
        ],
        ids=[
            "quoted-key",
            "single-quoted-key",
            "quoted-value",
            "anchor",
            "alias",
            "tag",
            "block-scalar",
            "next-line-value",
            "flow",
            "flow-item",
            "complex-key",
        ],
    )
    def test_non_plain_uses_syntax_is_an_error_even_for_other_actions(self, line: str) -> None:
        with pytest.raises(pin.PinError, match=r"uses|complex"):
            pin.parse_workflow("ci.yml", workflow() + line + "\n")

    @pytest.mark.parametrize(
        ("text", "label"),
        [
            (workflow() + "      - run: echo a\\\n        b\n", "backslash-continuation"),
            (workflow() + '      - run: echo "\\u0067roovemap"\n', "backslash-escape"),
            (workflow() + "      - run: |\n          printf 'a\\n'\n", "backslash-in-run-body"),
            (workflow().replace("\n", "\r\n"), "crlf"),
            (workflow() + "      - run: echo a\rb\n", "bare-cr"),
            (workflow() + "      - run: echo a\x0bb\n", "vertical-tab"),
            (workflow() + "      - run: echo a\x85b\n", "nel"),
            (workflow() + "      - run: echo a\u2028b\n", "line-separator"),
            (workflow() + "      - run: echo a\x00b\n", "nul"),
        ],
        ids=lambda value: value if len(value) < 30 else "",
    )
    def test_characters_that_can_hide_a_reference_are_an_error(self, text: str, label: str) -> None:
        assert label
        with pytest.raises(pin.PinError, match="forbidden character"):
            pin.parse_workflow("ci.yml", text)

    def test_tab_indentation_cannot_hide_a_use(self) -> None:
        with pytest.raises(pin.PinError):
            pin.parse_workflow("ci.yml", workflow(f"\tuses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT}"))

    def test_a_pin_after_a_dedent_following_a_block_scalar_is_still_checked(self) -> None:
        text = f"jobs:\n  a:\n    steps:\n      - run: |2\n          text\n    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{COMMIT}\n"
        with pytest.raises(pin.PinError):
            pin.parse_workflow("ci.yml", text)


class TestCollect:
    def test_collects_every_workflow_file(self, tmp_path: Path) -> None:
        (tmp_path / "a.yml").write_text(workflow())
        (tmp_path / "b.yaml").write_text(workflow(USES.replace("reusable-ci", "reusable-release")))
        assert [(file, name) for file, name, _, _ in pin.collect_pins(tmp_path)] == [("a.yml", "reusable-ci.yml"), ("b.yaml", "reusable-release.yml")]

    def test_no_pin_is_an_error(self, tmp_path: Path) -> None:
        (tmp_path / "a.yml").write_text("name: x\n")
        with pytest.raises(pin.PinError, match="no groovemap-music/automation pin"):
            pin.collect_pins(tmp_path)

    def test_a_bad_file_fails_the_whole_run(self, tmp_path: Path) -> None:
        (tmp_path / "a.yml").write_text(workflow())
        (tmp_path / "b.yml").write_text(workflow().replace(" # v0.1.0", ""))
        with pytest.raises(pin.PinError):
            pin.collect_pins(tmp_path)


class TestCommandLine:
    def test_offline_prints_the_selected_sha_without_network(self, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
        (tmp_path / "ci.yml").write_text(workflow())
        assert pin.main(["--workflows", str(tmp_path), "--offline", "--print-sha", "reusable-ci.yml"]) == 0
        assert capsys.readouterr().out == f"{COMMIT}\n"

    def test_conflicting_pins_for_one_workflow_are_an_error(self, tmp_path: Path) -> None:
        (tmp_path / "a.yml").write_text(workflow())
        (tmp_path / "b.yml").write_text(workflow().replace(COMMIT, FORK_COMMIT))
        assert pin.main(["--workflows", str(tmp_path), "--offline", "--print-sha", "reusable-ci.yml"]) == 2

    def test_a_verified_pin_passes_and_a_mismatch_fails(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        (tmp_path / "ci.yml").write_text(workflow())
        monkeypatch.setattr(pin, "ls_remote", lambda _tag: ANNOTATED)
        assert pin.main(["--workflows", str(tmp_path)]) == 0
        monkeypatch.setattr(pin, "ls_remote", lambda _tag: ANNOTATED.replace(COMMIT, FORK_COMMIT))
        assert pin.main(["--workflows", str(tmp_path)]) == 2

    def test_the_repository_workflows_are_well_formed(self) -> None:
        assert pin.main(["--offline"]) == 0
