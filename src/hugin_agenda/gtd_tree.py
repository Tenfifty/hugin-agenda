"""gtd.md as trees of list items, for dated lines with sub-items.

A date in backticks on a line holds for everything under it: a sub-item
without a date of its own inherits it, and one with a date of its own goes by
that date. On a given day the agenda gets every root that has something due
in it, with:

- the due lines, each with its open sub-items that are due too;
- the parents of a due line as structure, so a sub-item due before its
  parent, or under a parent without a date, keeps its place in the outline.
  Their other children stay in gtd.md.

A tick in the journal closes a gtd.md line once nothing is left open under it
there. A parent ticked while it still has open lines in gtd.md (because they
were never brought over, or were not ticked) stays open in gtd.md, but no
longer comes back by itself: it shows only as the parent of something due.
It is closed when its last open line is.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

from . import journal

H2_RE = re.compile(r"^##\s+(.+?)\s*$")
H3_RE = re.compile(r"^###\s+")
HEADING_RE = re.compile(r"^#{1,6}\s")
LIST_ITEM_RE = re.compile(r"^([ \t]*)-\s+\S")
CHECKBOX_RE = re.compile(r"^[ \t]*-\s+\[([ xX])\]\s+\S")
DATE_TOKEN_RE = re.compile(r"\s*`(\d{4}-\d{2}-\d{2})`")
# Routine rules in the overlay sections: a `{...}` mapping or a date range.
RULE_TOKEN_RE = re.compile(r"`(\{[^`]*\}|\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2})`")
CHECK_STATE_RE = re.compile(r"^([ \t]*-\s+\[)[ xX](\])")


@dataclass
class Node:
    line_number: int  # 1-based in gtd.md
    line: str
    indent: int
    checked: bool | None  # None: a plain list item, not a checkbox
    dates: list[date]
    parent: "Node | None" = None
    children: list["Node"] = field(default_factory=list)
    # Ticked in the journal while lines under it were still open in gtd.md.
    held: bool = False

    @property
    def text(self) -> str:
        return journal.normalize(self.line)

    def path(self) -> tuple[str, ...]:
        node, out = self, []
        while node is not None:
            out.append(node.text)
            node = node.parent
        return tuple(reversed(out))

    def walk(self):
        yield self
        for child in self.children:
            yield from child.walk()


def _indent(line: str) -> int:
    lead = line[: len(line) - len(line.lstrip(" \t"))]
    return len(lead.replace("\t", "    "))


def _dates(line: str) -> list[date]:
    out = []
    for token in DATE_TOKEN_RE.findall(line):
        try:
            out.append(date.fromisoformat(token))
        except ValueError:
            pass
    return out


def parse(text: str, overlay_headings: set[str]) -> list[Node]:
    """The list trees of gtd.md, routines left out.

    In the overlay sections (`## Tillägg`, `## Borttagningar`) only lines
    outside a `###` section and without a rule count; their sub-items come
    along. A heading or a blank line ends a tree.
    """
    roots: list[Node] = []
    stack: list[Node] = []
    in_overlay = False
    in_h3 = False
    skip_below: int | None = None  # indent of a rule line whose subtree is skipped
    for number, line in enumerate(text.splitlines(), start=1):
        if HEADING_RE.match(line):
            stack.clear()
            skip_below = None
            if h2 := H2_RE.match(line):
                in_overlay = h2.group(1) in overlay_headings
                in_h3 = False
            elif H3_RE.match(line):
                in_h3 = True
            continue
        if not line.strip() or not LIST_ITEM_RE.match(line):
            if not line.strip() or not line[:1].isspace():
                stack.clear()
                skip_below = None
            continue
        indent = _indent(line)
        if skip_below is not None:
            if indent > skip_below:
                continue
            skip_below = None
        if in_overlay and (in_h3 or RULE_TOKEN_RE.search(line)):
            skip_below = indent
            continue
        box = CHECKBOX_RE.match(line)
        node = Node(
            line_number=number,
            line=line.rstrip(),
            indent=indent,
            checked=(box.group(1).lower() == "x") if box else None,
            dates=_dates(line),
        )
        while stack and stack[-1].indent >= indent:
            stack.pop()
        if stack:
            node.parent = stack[-1]
            stack[-1].children.append(node)
        else:
            roots.append(node)
        stack.append(node)
    return roots


def read(gtd_path: Path | None, overlay_headings: set[str]) -> list[Node]:
    if not gtd_path or not gtd_path.exists():
        return []
    return parse(gtd_path.read_text(encoding="utf-8"), overlay_headings)


def since(node: Node, target: date) -> date | None:
    """The date `node` is due from on `target`: its own latest date reached, or
    its parent's. A line with dates of its own goes by them alone."""
    if node.dates:
        reached = [d for d in node.dates if d <= target]
        return max(reached) if reached else None
    return since(node.parent, target) if node.parent else None


def first_date(node: Node) -> date | None:
    """The earliest day the line can have been in an agenda: its own or
    inherited first date, or for a parent, the earliest date under it."""
    cursor: Node | None = node
    while cursor is not None:
        if cursor.dates:
            return min(cursor.dates)
        cursor = cursor.parent
    below = [min(n.dates) for n in node.walk() if n.dates]
    return min(below) if below else None


def is_due(node: Node, target: date) -> bool:
    return node.checked is False and not node.held and since(node, target) is not None


def _uncheck(line: str) -> str:
    return CHECK_STATE_RE.sub(r"\1 \2", line)


def _is_note(node: Node) -> bool:
    return node.checked is None and not any(n.checked is not None for n in node.walk())


def select(node: Node, pick, depth: int = 0, under_picked: bool = False) -> list[tuple[Node, int, bool]]:
    """(node, depth, picked) for the node and what is shown under it.

    A picked line takes its picked sub-items and its notes; a parent of a
    picked line comes as structure and takes only the branches with something
    picked in them.
    """
    picked = pick(node)
    out = [(node, depth, picked)]
    for child in node.children:
        if _is_note(child):
            if picked or under_picked:
                out.extend(select(child, lambda n: False, depth + 1, under_picked=True))
        elif any(pick(n) for n in child.walk()):
            out.extend(select(child, pick, depth + 1))
    return out


def _agenda_line(node: Node, picked: bool, target: date, prefix: str) -> str:
    line = node.line[len(prefix):] if node.line.startswith(prefix) else node.line.lstrip(" \t")
    line = _uncheck(DATE_TOKEN_RE.sub("", line))
    if picked and node.dates:
        day = since(node, target)
        if day is not None and day < target:
            line = journal.with_origin(line, day)
    return line


def due_blocks(roots: list[Node], target: date) -> list[tuple[date, list[str]]]:
    """(earliest date due, lines) for every root with something due on `target`,
    earliest first."""
    pick = lambda n: is_due(n, target)  # noqa: E731
    blocks: list[tuple[date, list[str]]] = []
    for root in roots:
        due = [since(n, target) for n in root.walk() if pick(n)]
        if not due:
            continue
        prefix = root.line[: len(root.line) - len(root.line.lstrip(" \t"))]
        lines = [_agenda_line(n, picked, target, prefix) for n, _, picked in select(root, pick)]
        blocks.append((min(due), lines))
    blocks.sort(key=lambda block: block[0])
    return blocks


@dataclass
class WeekLine:
    depth: int
    text: str  # the line without checkbox, date token or indent
    dated: bool  # picked, with a date of its own (not inherited, not structure)
    day: date | None  # that date, for a dated line


def week_blocks(roots: list[Node], pick, target: date) -> list[list[WeekLine]]:
    """Blocks of the lines `pick` chooses, with their parents as structure and
    no notes, earliest first. `target` is the day dates are read against."""
    blocks: list[tuple[date, list[WeekLine]]] = []
    for root in roots:
        days = [since(n, target) for n in root.walk() if pick(n)]
        if not days:
            continue
        out = []
        for node, depth, picked in select(root, pick):
            if node.checked is None and _is_note(node):
                continue
            text = journal.normalize(DATE_TOKEN_RE.sub("", node.line))
            dated = picked and bool(node.dates)
            out.append(WeekLine(depth, text, dated, since(node, target) if dated else None))
        blocks.append((min(days), out))
    blocks.sort(key=lambda block: block[0])
    return [lines for _, lines in blocks]


def new_on(roots: list[Node], day: date) -> list[list[WeekLine]]:
    """What becomes due on `day`: lines whose own or inherited date is `day`."""
    return week_blocks(roots, lambda n: is_due(n, day) and since(n, day) == day, day)


def overdue_before(roots: list[Node], start: date) -> list[list[WeekLine]]:
    """What is due already before `start` and still open."""
    before = start - timedelta(days=1)
    return week_blocks(roots, lambda n: is_due(n, before), before)


def generated_texts(roots: list[Node]) -> set[str]:
    """Normalized texts of every line the agenda can bring over from gtd.md:
    lines with a date of their own or inherited, and their parents."""
    out: set[str] = set()
    for root in roots:
        for node in root.walk():
            if node.checked is not None and first_date(node) is not None:
                out.add(node.text)
    return out


def apply_journal_ticks(roots: list[Node], ticks: list[tuple[date, tuple[str, ...]]]) -> dict[int, str]:
    """Close the gtd.md lines the journal has ticked, children before parents.

    `ticks` are (day, path) from journal.ticked_paths. A tick counts from the
    line's first date on, so an old tick of the same text closes nothing. When
    several open lines share a text, the tick must also sit under the same
    parents. A ticked line with something still open under it in gtd.md is
    marked held instead. Returns the lines to tick: line number -> normalized
    text.
    """
    nodes = [n for root in roots for n in root.walk() if n.checked is False]
    count: dict[str, int] = {}
    for node in nodes:
        count[node.text] = count.get(node.text, 0) + 1

    def ticked(node: Node) -> bool:
        first = first_date(node)
        if first is None:
            return False
        unique = count[node.text] == 1
        path = node.path()
        return any(
            day >= first and tick[-1] == node.text and (unique or tick == path)
            for day, tick in ticks
        )

    to_tick: dict[int, str] = {}

    def close(node: Node) -> bool:
        """Whether nothing is open in `node` after this pass."""
        children_done = all([close(child) for child in node.children])
        if node.checked is None:
            return children_done
        if node.checked:
            return True
        if not ticked(node):
            return False
        if children_done:
            node.checked = True
            to_tick[node.line_number] = node.text
            return True
        node.held = True
        return False

    for root in roots:
        close(root)
    return to_tick


def open_children(lines: list[str], index: int) -> bool:
    """Whether the gtd.md line at 0-based `index` has an unticked checkbox under it."""
    depth = _indent(lines[index])
    for line in lines[index + 1:]:
        if not line.strip() or HEADING_RE.match(line) or _indent(line) <= depth:
            return False
        if (box := CHECKBOX_RE.match(line)) and box.group(1) == " ":
            return True
    return False
