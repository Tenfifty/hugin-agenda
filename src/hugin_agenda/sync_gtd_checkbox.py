"""Sync a toggled journal checkbox back to gtd.md."""
from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from .config import AgendaConfig, load_config
from .gtd_tree import open_children
from .journal import ISO_DATE_TOKEN_RE, normalize


CHECKBOX_RE = re.compile(r"^([ \t]*-\s+\[)([ xX])(\]\s+)(.*\S)\s*$")
H2_RE = re.compile(r"^##\s+(.+?)\s*$")


@dataclass(frozen=True)
class CheckboxLine:
    checked: bool
    text: str


@dataclass(frozen=True)
class SyncResult:
    matched: int
    changed: int
    status: str


def parse_checkbox_line(line: str) -> CheckboxLine | None:
    match = CHECKBOX_RE.match(line)
    if not match:
        return None
    return CheckboxLine(checked=match.group(2).lower() == "x", text=match.group(4))


def _checkbox_text(line: str) -> str | None:
    parsed = parse_checkbox_line(line)
    return parsed.text if parsed else None


def _replace_checkbox_state(line: str, checked: bool) -> str:
    match = CHECKBOX_RE.match(line)
    if not match:
        return line
    marker = "x" if checked else " "
    return f"{match.group(1)}{marker}{match.group(3)}{match.group(4)}"


def excluded_section_headings(cfg: AgendaConfig) -> set[str]:
    additions_heading, removals_heading = cfg.resolved_overlay_headings()
    return {
        additions_heading,
        removals_heading,
        "Additions",
        "Removals",
        "Tillägg",
        "Borttagningar",
    }


def _candidate_indexes(
    lines: list[str], target_text: str, excluded_h2s: set[str]
) -> list[int]:
    """Lines whose text matches, compared without date token and origin date.

    The journal copy of a dated line has no date token and may carry the day
    it became due, `(30/9)`. In the overlay sections only dated one-offs
    count, and only when no line elsewhere matches: a routine there is a
    rule, not a task to tick.
    """
    wanted = normalize(target_text)
    plain: list[int] = []
    dated_overlay: list[int] = []
    in_excluded_section = False
    for idx, line in enumerate(lines):
        if match := H2_RE.match(line):
            heading = match.group(1).strip()
            in_excluded_section = heading in excluded_h2s
            continue
        if in_excluded_section and not ISO_DATE_TOKEN_RE.search(line):
            continue
        text = _checkbox_text(line)
        if text is not None and normalize(text) == wanted:
            (dated_overlay if in_excluded_section else plain).append(idx)
    # A task elsewhere wins over a dated overlay line with the same text.
    return plain or dated_overlay


def tick_lines(gtd_path: Path, wanted: dict[int, str]) -> list[int]:
    """Tick the given 1-based lines of gtd.md, each only if it still reads as expected.

    `wanted` maps a line number to the normalized text it had when parsed.
    A line that has moved or changed since is left alone. Returns the line
    numbers that were ticked.
    """
    text = gtd_path.read_text(encoding="utf-8")
    lines = text.splitlines()
    done: list[int] = []
    for number, expected in sorted(wanted.items()):
        if not 1 <= number <= len(lines):
            continue
        line = lines[number - 1]
        parsed = parse_checkbox_line(line)
        if parsed is None or parsed.checked or normalize(line) != expected:
            continue
        lines[number - 1] = _replace_checkbox_state(line, True)
        done.append(number)
    if done:
        trailing_newline = "\n" if text.endswith("\n") else ""
        gtd_path.write_text("\n".join(lines) + trailing_newline, encoding="utf-8")
    return done


def sync_gtd_checkbox_line(
    gtd_path: Path,
    line: str,
    excluded_h2s: set[str],
    *,
    dry_run: bool = False,
) -> SyncResult:
    target = parse_checkbox_line(line)
    if target is None:
        return SyncResult(matched=0, changed=0, status="not-checkbox")
    if not gtd_path.exists():
        return SyncResult(matched=0, changed=0, status="missing-gtd")

    text = gtd_path.read_text(encoding="utf-8")
    lines = text.splitlines()
    indexes = _candidate_indexes(lines, target.text, excluded_h2s)
    if not indexes:
        return SyncResult(matched=0, changed=0, status="no-match")
    if len(indexes) > 1:
        return SyncResult(matched=len(indexes), changed=0, status="ambiguous")

    idx = indexes[0]
    if target.checked and not parse_checkbox_line(lines[idx]).checked and open_children(lines, idx):
        # Its sub-items in gtd.md are not all done, whether or not they were
        # brought into the agenda: the line stays open there.
        return SyncResult(matched=1, changed=0, status="open-children")
    updated = _replace_checkbox_state(lines[idx], target.checked)
    if updated == lines[idx]:
        return SyncResult(matched=1, changed=0, status="already-synced")

    if not dry_run:
        lines[idx] = updated
        trailing_newline = "\n" if text.endswith("\n") else ""
        gtd_path.write_text("\n".join(lines) + trailing_newline, encoding="utf-8")
    return SyncResult(matched=1, changed=1, status="updated")


def parse_args(cfg: AgendaConfig) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Sync the checkbox state from one journal todo line to the matching "
            "line in gtd.md, ignoring leading whitespace and current checkbox state."
        )
    )
    parser.add_argument(
        "--line",
        required=True,
        help="The full markdown checkbox line after toggling.",
    )
    parser.add_argument(
        "--gtd",
        default=str(cfg.gtd_path) if cfg.gtd_path else None,
        help=(
            "Path to gtd.md "
            f"(default: {cfg.gtd_path if cfg.gtd_path else 'set agenda.gtd_path in config'})"
        ),
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Report what would happen without writing gtd.md.",
    )
    return parser.parse_args()


def main() -> int:
    cfg = load_config()
    args = parse_args(cfg)
    if not args.gtd:
        print(
            "No GTD path provided. Pass --gtd or set agenda.gtd_path in "
            "~/.config/hugin/agenda.yaml.",
            file=sys.stderr,
        )
        return 2

    result = sync_gtd_checkbox_line(
        Path(args.gtd).expanduser(),
        args.line,
        excluded_section_headings(cfg),
        dry_run=args.dry_run,
    )
    if result.status == "updated" and args.dry_run:
        print("[dry-run] Would sync 1 GTD checkbox.")
    elif result.status == "updated":
        print("Synced 1 GTD checkbox.")
    elif result.status == "open-children":
        print(
            "Inte avbockad i gtd.md: den har öppna underpunkter där."
            if cfg.language == "sv"
            else "Not ticked in gtd.md: it has open sub-items there.",
            file=sys.stderr,
        )
    elif result.status == "already-synced":
        print("GTD checkbox already had that state.")
    elif result.status == "ambiguous":
        print(
            f"Found {result.matched} matching GTD checkbox lines; not syncing ambiguously.",
            file=sys.stderr,
        )
        return 3
    elif result.status == "missing-gtd":
        print(f"GTD file not found: {args.gtd}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
