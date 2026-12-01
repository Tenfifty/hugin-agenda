"""Read the journal: which agenda lines were ticked, and which roll over.

The journal is newest-first, one `## <YYYY-MM-DD ...>` entry per day with an
`### Agenda` checklist in it. Two things are read from it when a new agenda
is built:

- Ticked lines, so a dated gtd.md line that was ticked in the journal with a
  mouse click (and so never synced) is not handed out again.
- The previous day's unticked lines that the agenda did not generate. Those
  are the user's own, written or scheduled straight into the agenda, and they
  roll to the next day until they are ticked or deleted. A line the agenda
  generated (calendar event, routine, dated gtd.md line) never rolls: the
  event is over, a missed routine is not piled up, and a dated line comes back
  from gtd.md by itself.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

ENTRY_RE = re.compile(r"^##\s+<(\d{4}-\d{2}-\d{2})\b")
AGENDA_HEADING_RE = re.compile(r"^###\s+Agenda\b")
HEADING_RE = re.compile(r"^#{1,3}\s")
CHECKBOX_RE = re.compile(r"^([ \t]*)-\s+\[([ xX])\]\s+(.*\S)\s*$")
ISO_DATE_TOKEN_RE = re.compile(r"\s*`\d{4}-\d{2}-\d{2}`")
ORIGIN_RE = re.compile(r"\s*\((\d{1,2})/(\d{1,2})\)")
# A calendar event, as agenda.event_line writes it: `*{09:00 - 09:30}*`.
EVENT_MARKER_RE = re.compile(r"\*\{\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}\s*\}\*")
# A time the user or an overlay put on a line: `*~{15:00}*`, `*~{15:00 - 15:30}*`.
OWN_TIME_MARKER_RE = re.compile(r"\s*\*\s*~\{[^}]*\}\s*\*")
# A research sidecar link and its status marker have to stay last on the line
# (research.MARKER_RE anchors on the end), so the origin date goes before them.
RESEARCH_TAIL_RE = re.compile(r"(\s*\[\[[^\]]+\|Research\]\](?:\s*[🔄❓✅🛑]️?)?)\s*$")
# What a user appends to a routine line to note how it went: "+23m", "2", "(kort)".
ANNOTATION_RE = re.compile(r"^[+\d(]")


@dataclass
class Entry:
    day: date
    lines: list[str]


@dataclass
class Node:
    line: str
    indent: int
    checked: bool | None  # None: not a checkbox line
    children: list["Node"] = field(default_factory=list)

    def is_open(self) -> bool:
        return self.checked is False or any(child.is_open() for child in self.children)


def normalize(line: str) -> str:
    """The text of a line, for comparing a journal line with its gtd.md source.

    Drops the checkbox, a date token and the origin date a rolled or overdue
    line carries, so `- [x] Ring VVS (30/9)` matches `- [ ] Ring VVS `2026-09-30``.
    """
    match = CHECKBOX_RE.match(line)
    text = match.group(3) if match else line.strip().removeprefix("- ").strip()
    text = ORIGIN_RE.sub("", ISO_DATE_TOKEN_RE.sub("", text))
    return " ".join(text.split())


def parse_entries(text: str) -> list[Entry]:
    entries: list[Entry] = []
    for line in text.splitlines():
        match = ENTRY_RE.match(line)
        if match:
            entries.append(Entry(day=date.fromisoformat(match.group(1)), lines=[]))
        elif entries:
            entries[-1].lines.append(line)
    return entries


def read_entries(journal_path: Path | None) -> list[Entry]:
    if not journal_path or not journal_path.exists():
        return []
    return parse_entries(journal_path.read_text(encoding="utf-8"))


def agenda_lines(entry: Entry) -> list[str]:
    out: list[str] = []
    inside = False
    for line in entry.lines:
        if AGENDA_HEADING_RE.match(line):
            inside = True
        elif HEADING_RE.match(line):
            inside = False
        elif inside:
            out.append(line)
    return out


def ticked(entries: list[Entry]) -> list[tuple[date, str]]:
    """Every ticked agenda line, at any indent, as (entry day, normalized text)."""
    out: list[tuple[date, str]] = []
    for entry in entries:
        for line in agenda_lines(entry):
            match = CHECKBOX_RE.match(line)
            if match and match.group(2).lower() == "x":
                out.append((entry.day, normalize(line)))
    return out


def ticked_paths(entries: list[Entry]) -> list[tuple[date, tuple[str, ...]]]:
    """Every ticked agenda line as (entry day, normalized texts from its
    top-level line down to it), so a sub-item can be told from another with
    the same text."""
    out: list[tuple[date, tuple[str, ...]]] = []

    def visit(node: "Node", above: tuple[str, ...]) -> None:
        path = above + (normalize(node.line),)
        if node.checked:
            out.append((entry.day, path))
        for child in node.children:
            visit(child, path)

    for entry in entries:
        for root in _tree(agenda_lines(entry)):
            visit(root, ())
    return out


def _indent(line: str) -> int:
    lead = line[: len(line) - len(line.lstrip(" \t"))]
    return len(lead.replace("\t", "    "))


def _tree(lines: list[str]) -> list[Node]:
    roots: list[Node] = []
    stack: list[Node] = []
    for line in lines:
        if not line.strip():
            continue
        match = CHECKBOX_RE.match(line)
        node = Node(
            line=line.rstrip(),
            indent=_indent(line),
            checked=(match.group(2).lower() == "x") if match else None,
        )
        while stack and stack[-1].indent >= node.indent:
            stack.pop()
        (stack[-1].children if stack else roots).append(node)
        stack.append(node)
    return roots


def _untick(line: str) -> str:
    return re.sub(r"^([ \t]*-\s+\[)[xX](\])", r"\1 \2", line)


def _open_lines(node: Node, prefix: str) -> list[str]:
    """The node and what is still open under it, with the leading `prefix` cut.

    Ticked sub-items are dropped; a ticked item with open ones under it is
    kept and unticked, since it is not done. Plain lines (notes) follow their
    parent.
    """
    line = node.line[len(prefix):] if node.line.startswith(prefix) else node.line.lstrip(" \t")
    out = [_untick(line)]
    for child in node.children:
        if child.checked is None or child.is_open():
            out.extend(_open_lines(child, prefix))
    return out


def with_origin(line: str, day: date) -> str:
    if ORIGIN_RE.search(line):
        return line
    label = f"({day.day}/{day.month})"
    tail = RESEARCH_TAIL_RE.search(line)
    if tail:
        return f"{line[: tail.start()].rstrip()} {label}{tail.group(1)}"
    return f"{line.rstrip()} {label}"


def is_generated(line: str, routines: set[str], dated: set[str]) -> bool:
    """Whether the agenda wrote this line itself.

    `routines` and `dated` are normalized texts: the template's lines and the
    rule-driven overlay lines, and the dated gtd.md lines. A routine still
    counts when the user appended a note to it ("Städa, 30m +23m").
    """
    if EVENT_MARKER_RE.search(line):
        return True
    text = normalize(line)
    if text in routines or text in dated:
        return True
    for routine in routines:
        if text.startswith(routine + " ") and ANNOTATION_RE.match(text[len(routine) + 1 :]):
            return True
    return False


def routine_key(text: str) -> str:
    """What a routine is known by from day to day: the text before a comma,
    so `Städa, 30m` and `Städa, 20m` are the same routine."""
    return text.split(",", 1)[0].strip()


def _routine_of(line: str, routines: set[str]) -> str | None:
    """The routine a line is, also with a note appended to it."""
    text = normalize(line)
    if text in routines:
        return text
    for routine in routines:
        if text.startswith(routine + " ") and ANNOTATION_RE.match(text[len(routine) + 1 :]):
            return routine
    return None


def carry_over(entry: Entry, routines: set[str], dated: set[str]) -> list[list[str]]:
    """carry_over_anchored without the anchors."""
    return [lines for lines, _ in carry_over_anchored(entry, routines, dated)]


def carry_over_anchored(
    entry: Entry, routines: set[str], dated: set[str]
) -> list[tuple[list[str], str | None]]:
    """The blocks of `entry`'s agenda that roll to the next day.

    A top-level line the user wrote rolls with its open sub-items if anything
    in it is unticked. Under a line the agenda generated, the user's open
    sub-items roll as lines of their own. A rolled line gets the day it was
    first left undone, as `(27/11)`, and keeps it on later days; a time the
    user put on it is dropped, since it belonged to that day. A generated
    sub-item under a generated line (a dated gtd.md block) does not roll
    either; the user's own lines anywhere under it do, with the gtd.md lines
    above them as structure, so the block can be merged with the one gtd.md
    gives the next day.

    Each block comes with an anchor: for the user's lines under a routine,
    the routine's key (routine_key), so the next agenda can put them under
    the first line of the same routine; otherwise None.
    """
    blocks: list[tuple[list[str], str | None]] = []

    def from_gtd(node: Node) -> bool:
        return normalize(node.line) in dated and not EVENT_MARKER_RE.search(node.line)

    def visit(node: Node, above: list[Node], anchor: str | None) -> None:
        if is_generated(node.line, routines, dated):
            # Parents from gtd.md come along as structure, a routine or an
            # event does not; under a routine the lines are anchored to it.
            below = above + [node] if from_gtd(node) else []
            routine = None if from_gtd(node) else _routine_of(node.line, routines)
            if EVENT_MARKER_RE.search(node.line):
                routine = None
            child_anchor = routine_key(routine) if routine else None
            for child in node.children:
                if child.checked is not None:
                    visit(child, below, child_anchor)
            return
        if not node.is_open():
            return
        top = above[0] if above else node
        prefix = top.line[: len(top.line) - len(top.line.lstrip(" \t"))]
        lines = _open_lines(node, prefix)
        lines[0] = with_origin(OWN_TIME_MARKER_RE.sub("", lines[0]), entry.day)
        parents = [
            _untick(OWN_TIME_MARKER_RE.sub("", ORIGIN_RE.sub("", ISO_DATE_TOKEN_RE.sub("", n.line))))
            for n in above
        ]
        parents = [line[len(prefix):] if line.startswith(prefix) else line.lstrip(" \t") for line in parents]
        blocks.append((parents + lines, anchor))

    for root in _tree(agenda_lines(entry)):
        if root.checked is not None:
            visit(root, [], None)
    return blocks


def merge_blocks(a: list[str], b: list[str]) -> list[str]:
    """Block `b` merged into block `a`, which has the same top line.

    Lines are matched by their text under the same parent; what `b` has that
    `a` lacks goes last under its parent. Of two matching lines the one with
    an origin date is kept. Indentation is rewritten with tabs.
    """
    def same(x: Node, y: Node) -> bool:
        return (x.checked is None) == (y.checked is None) and normalize(x.line) == normalize(y.line)

    def merge(x: Node, y: Node) -> None:
        if ORIGIN_RE.search(y.line) and not ORIGIN_RE.search(x.line):
            x.line = y.line
        for child in y.children:
            match = next((c for c in x.children if same(c, child)), None)
            if match is None:
                x.children.append(child)
            else:
                merge(match, child)

    def lines(node: Node, depth: int) -> list[str]:
        out = ["\t" * depth + node.line.lstrip(" \t")]
        for child in node.children:
            out += lines(child, depth + 1)
        return out

    first, second = _tree(a), _tree(b)
    merge(first[0], second[0])
    out: list[str] = []
    for root in first + second[1:]:
        out += lines(root, 0)
    return out


def previous_entry(entries: list[Entry], target: date) -> Entry | None:
    earlier = [entry for entry in entries if entry.day < target]
    return max(earlier, key=lambda entry: entry.day) if earlier else None
