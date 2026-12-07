"""Generate a daily agenda from calendar + GTD."""
from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path

from hugin import gws

from .config import AgendaConfig, load_config
from . import gtd_tree, journal
from . import week as week_view
from .overlays import (
    Addition,
    OverlayWarning,
    Removal,
    active_additions,
    active_removals,
    apply_removals,
    is_dated,
    list_section_names,
    parse_overlays_with_warnings,
)
from .sync_gtd_checkbox import tick_lines


@dataclass
class CalendarEvent:
    title: str
    start: datetime
    end: datetime
    all_day: bool = False


@dataclass
class AgendaItem:
    at: datetime
    lines: list[str]
    kind: str
    protected: bool = False


@dataclass
class GtdTaskBlock:
    lines: list[str]
    duration_slots: int
    # Rolled over from the previous day: the user's own line, which a removal
    # pattern must not delete, since it would then be gone for good.
    protected: bool = False
    # Rolled from under a routine: goes under the first line of the routine
    # with this key (journal.routine_key) in the new agenda, if there is one.
    anchor: str | None = None


@dataclass
class FixedAgendaBlock:
    lines: list[str]
    start: datetime
    end: datetime


class AgendaError(RuntimeError):
    pass


def parse_args(cfg: AgendaConfig) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Generate agenda template for today/tomorrow with calendar events and "
            "weekday GTD tasks."
        )
    )
    parser.add_argument(
        "--today",
        action="store_true",
        help="Generate agenda for today (default: tomorrow)",
    )
    parser.add_argument(
        "--date",
        help="Generate agenda for a specific date (YYYY-MM-DD). Overrides --today.",
    )
    parser.add_argument(
        "--template",
        help=f"Override base template (default: {cfg.base_template!r}).",
    )
    parser.add_argument(
        "--calendar",
        default=cfg.calendar_id,
        help=f"Calendar id to read (default: {cfg.calendar_id})",
    )
    parser.add_argument(
        "--override",
        help=(
            "Force a named gtd.md overlay section (its items fire regardless of "
            "the section's date rule). Other sections still evaluate normally."
        ),
    )
    parser.add_argument(
        "--no-named-sections",
        action="store_true",
        help=(
            "Suppress every named overlay section regardless of date rules; "
            "only the base template plus per-line additions/removals fire."
        ),
    )
    parser.add_argument(
        "--week",
        action="store_true",
        help=(
            "Print a read-only overview of seven days starting at the target date "
            "(tomorrow, or --today / --date): calendar, dated additions and routines."
        ),
    )
    parser.add_argument(
        "--events",
        action="store_true",
        help=(
            "Print the target date's calendar events as JSON, as the agenda would "
            "write them (after the removal rules), and exit. For refreshing an "
            "agenda that is already written."
        ),
    )
    parser.add_argument(
        "--list-overrides",
        action="store_true",
        help="Print the names of overlay sections in gtd.md and exit.",
    )
    args = parser.parse_args()
    if args.override and args.no_named_sections:
        parser.error("--override and --no-named-sections are mutually exclusive")
    return args


def local_tzinfo():
    return datetime.now().astimezone().tzinfo


def template_path(template_name: str, cfg: AgendaConfig) -> Path:
    return cfg.templates_dir / f"agenda_{template_name}.md"


def fetch_events(cfg: AgendaConfig, target_date: date, calendar_id: str) -> list[CalendarEvent]:
    tz = local_tzinfo()
    day_start = datetime.combine(target_date, time(0, 0), tzinfo=tz)
    day_end = day_start + timedelta(days=1)

    items = gws.list_events(cfg, calendar_id, day_start, day_end)
    events: list[CalendarEvent] = []
    for item in items:
        if item.get("status") == "cancelled":
            continue

        start, start_all_day = gws.parse_event_time(item.get("start", {}))
        end, end_all_day = gws.parse_event_time(item.get("end", {}))
        if not start or not end:
            continue

        all_day = start_all_day or end_all_day
        if all_day:
            end = end - timedelta(minutes=1)
        if end <= start:
            end = start + timedelta(minutes=30)

        title = str(item.get("summary") or "(untitled)")
        events.append(CalendarEvent(title=title, start=start, end=end, all_day=all_day))
    return events


def event_line(event: CalendarEvent) -> str:
    start_text = event.start.strftime("%H:%M")
    end_text = event.end.strftime("%H:%M")
    return f"- [ ] {event.title} *{{{start_text} - {end_text}}}*"


_TIME_MARKER_RE = re.compile(
    r"\*\s*~?\{\s*([01]?\d|2[0-3]):([0-5]\d)"
    r"(?:\s*-\s*([01]?\d|2[0-3]):([0-5]\d))?\s*\}\s*\*"
)


def timed_block_from_task(
    task: GtdTaskBlock,
    target_date: date,
    slot_minutes: int,
) -> FixedAgendaBlock | None:
    if not task.lines:
        return None
    match = _TIME_MARKER_RE.search(task.lines[0])
    if not match:
        return None

    tz = local_tzinfo()
    start = datetime.combine(
        target_date,
        time(int(match.group(1)), int(match.group(2))),
        tzinfo=tz,
    )
    duration = timedelta(minutes=slot_minutes * max(1, task.duration_slots))
    if match.group(3) is not None and match.group(4) is not None:
        end = datetime.combine(
            target_date,
            time(int(match.group(3)), int(match.group(4))),
            tzinfo=tz,
        )
        if end <= start:
            end = start + duration
    else:
        end = start + duration
    return FixedAgendaBlock(lines=task.lines, start=start, end=end)


def split_fixed_task_blocks(
    tasks: list[GtdTaskBlock],
    target_date: date,
    slot_minutes: int,
) -> tuple[list[FixedAgendaBlock], list[GtdTaskBlock]]:
    fixed: list[FixedAgendaBlock] = []
    floating: list[GtdTaskBlock] = []
    for task in tasks:
        fixed_block = timed_block_from_task(task, target_date, slot_minutes)
        if fixed_block is None:
            floating.append(task)
        else:
            fixed.append(fixed_block)
    return fixed, floating


def replace_header_date(template_lines: list[str], target_date: date) -> None:
    for idx, line in enumerate(template_lines):
        if line.startswith("## "):
            header = f"## <{target_date.isoformat()} {target_date.strftime('%a')}>"
            template_lines[idx] = header
            return


def find_agenda_insertion_index(lines: list[str]) -> int:
    """Return index of the marker blank line in the template.

    The marker is the first blank line whose preceding non-blank line is a
    list item (``- ...``). Items are inserted at this index; the renderer
    consumes the blank line so it acts as a marker only. Templates without a
    marker fall back to appending at the end.
    """
    for idx, line in enumerate(lines):
        if line.strip():
            continue
        for back in range(idx - 1, -1, -1):
            prev = lines[back]
            if not prev.strip():
                continue
            if prev.lstrip().startswith("-"):
                return idx
            break
    return len(lines)


def insert_overlay_warnings(
    lines: list[str],
    warnings: list[OverlayWarning],
) -> list[str]:
    if not warnings:
        return lines

    block = ["> [!warning] hugin-agenda overlay warnings"]
    for warning in warnings:
        block.append(
            f"> - gtd.md:{warning.line_number} "
            f"(## {warning.heading}): {warning.message}"
        )
        block.append(f">   Source: {warning.line}")
    block.append("")

    insert_idx = 0
    for idx, line in enumerate(lines):
        if line.startswith("### Agenda"):
            insert_idx = idx
            break
        if idx == 0 and line.startswith("## "):
            insert_idx = 1
    return lines[:insert_idx] + block + lines[insert_idx:]


def parse_gtd_week_tasks(cfg: AgendaConfig, target_date: date) -> list[GtdTaskBlock]:
    if not cfg.gtd_path or not cfg.gtd_path.exists():
        return []
    text = cfg.gtd_path.read_text(encoding="utf-8")
    lines = text.splitlines()

    week_headings = ("Vecka", "Week")
    week_start = None
    for idx, line in enumerate(lines):
        for heading in week_headings:
            if re.match(rf"^##\s+{re.escape(heading)}\s*$", line):
                week_start = idx + 1
                break
        if week_start is not None:
            break
    if week_start is None:
        return []

    week_end = len(lines)
    for idx in range(week_start, len(lines)):
        if re.match(r"^##\s+", lines[idx]):
            week_end = idx
            break

    weekday_names = cfg.resolved_weekday_names()
    weekday_name = weekday_names[target_date.weekday()]
    day_start = None
    for idx in range(week_start, week_end):
        if re.match(rf"^###\s+{re.escape(weekday_name)}\s*$", lines[idx]):
            day_start = idx + 1
            break
    if day_start is None:
        return []

    day_end = week_end
    for idx in range(day_start, week_end):
        if re.match(r"^###\s+", lines[idx]):
            day_end = idx
            break

    day_lines = lines[day_start:day_end]
    top_level_task_re = re.compile(r"^-\s+\[\s\]\s+.*\S\s*$")
    indented_line_re = re.compile(r"^[ \t]+")
    indented_checkbox_re = re.compile(r"^[ \t]+-\s+\[[ xX]\]\s+")

    tasks: list[GtdTaskBlock] = []
    idx = 0
    while idx < len(day_lines):
        line = day_lines[idx]
        if not top_level_task_re.match(line):
            idx += 1
            continue

        block_lines = [line]
        subitem_count = 0
        cursor = idx + 1
        while cursor < len(day_lines):
            candidate = day_lines[cursor]
            if not indented_line_re.match(candidate):
                break
            block_lines.append(candidate)
            if indented_checkbox_re.match(candidate):
                subitem_count += 1
            cursor += 1

        duration_slots = max(1, subitem_count)
        tasks.append(GtdTaskBlock(lines=block_lines, duration_slots=duration_slots))
        idx = cursor

    return tasks


def gtd_week_lines(cfg: AgendaConfig) -> list[str]:
    """Every top-level task line under `## Week`, whichever day it stands on."""
    if not cfg.gtd_path or not cfg.gtd_path.exists():
        return []
    out: list[str] = []
    inside = False
    for line in cfg.gtd_path.read_text(encoding="utf-8").splitlines():
        if re.match(r"^##\s+", line):
            inside = bool(re.match(r"^##\s+(Vecka|Week)\s*$", line))
        elif inside and re.match(r"^-\s+\[[ xX]\]\s+", line):
            out.append(line)
    return out


def overlay_headings(cfg: AgendaConfig) -> set[str]:
    additions_heading, removals_heading = cfg.resolved_overlay_headings()
    return {additions_heading, removals_heading, "Additions", "Removals", "Tillägg", "Borttagningar"}


def read_gtd_tree(cfg: AgendaConfig) -> list[gtd_tree.Node]:
    return gtd_tree.read(cfg.gtd_path, overlay_headings(cfg))


def mark_ticked_in_journal(
    roots: list[gtd_tree.Node],
    entries: list[journal.Entry],
    additions: list[Addition] | None = None,
) -> dict[int, str]:
    """Close the gtd.md lines the journal has ticked.

    A line ticked in the journal with a mouse click is never synced to
    gtd.md, and would come back the next day. Only a tick on or after the
    line's date counts, so an old tick of the same text does not close a new
    date, and a line is closed only once nothing is open under it in gtd.md
    (see gtd_tree.apply_journal_ticks). Dated `additions` are marked done to
    match, for the week view. Returns the gtd.md lines to tick: line number ->
    normalized text.
    """
    to_tick = gtd_tree.apply_journal_ticks(roots, journal.ticked_paths(entries))
    if additions:
        done = {
            n.line_number
            for root in roots
            for n in root.walk()
            if n.checked or n.held
        }
        for addition in additions:
            if is_dated(addition) and addition.line_number in done:
                addition.checked = True
    return to_tick


def generated_texts(
    cfg: AgendaConfig,
    template_file: Path,
    additions: list[Addition],
    roots: list[gtd_tree.Node],
) -> tuple[set[str], set[str]]:
    """Normalized texts of the lines the agenda writes itself: (routines, from gtd.md)."""
    template_lines = template_file.read_text(encoding="utf-8").splitlines()
    routine_lines = week_view.template_routines(template_lines) + gtd_week_lines(cfg)
    routine_lines += [a.text for a in additions if not is_dated(a)]
    routines = {journal.normalize(line) for line in routine_lines}
    return routines, gtd_tree.generated_texts(roots)


def carried_tasks(
    cfg: AgendaConfig,
    entries: list[journal.Entry],
    target_date: date,
    template_file: Path,
    additions: list[Addition],
    roots: list[gtd_tree.Node],
) -> list[GtdTaskBlock]:
    """The user's own unticked lines from the previous agenda, rolled to this one."""
    previous = journal.previous_entry(entries, target_date)
    if previous is None:
        return []
    routines, dated = generated_texts(cfg, template_file, additions, roots)
    tasks: list[GtdTaskBlock] = []
    for block, anchor in journal.carry_over_anchored(previous, routines, dated):
        sub_items = sum(1 for line in block[1:] if journal.CHECKBOX_RE.match(line))
        tasks.append(
            GtdTaskBlock(
                lines=block, duration_slots=max(1, sub_items), protected=True, anchor=anchor
            )
        )
    return tasks


def due_tasks(roots: list[gtd_tree.Node], target_date: date) -> list[GtdTaskBlock]:
    """Dated gtd.md lines that are due, from their date until ticked, with their
    due sub-items and with their parents as structure."""
    tasks: list[GtdTaskBlock] = []
    for _, lines in gtd_tree.due_blocks(roots, target_date):
        sub_items = sum(1 for line in lines[1:] if journal.CHECKBOX_RE.match(line))
        tasks.append(GtdTaskBlock(lines=lines, duration_slots=max(1, sub_items)))
    return tasks


def merge_tasks(tasks: list[GtdTaskBlock]) -> list[GtdTaskBlock]:
    """One block per top line: a rolled block with parents from gtd.md joins
    the block gtd.md gives for the same parents. Single lines are left as
    they are."""
    out: list[GtdTaskBlock] = []
    by_top: dict[str, GtdTaskBlock] = {}
    for task in tasks:
        key = journal.normalize(task.lines[0])
        base = by_top.get(key)
        if base is not None and (len(base.lines) > 1 or len(task.lines) > 1):
            # gtd.md's order wins; the rolled lines go last under their parents.
            if base.protected and not task.protected:
                base.lines = journal.merge_blocks(task.lines, base.lines)
            else:
                base.lines = journal.merge_blocks(base.lines, task.lines)
            base.protected = base.protected or task.protected
            sub_items = sum(1 for line in base.lines[1:] if journal.CHECKBOX_RE.match(line))
            base.duration_slots = max(1, sub_items)
            continue
        by_top.setdefault(key, task)
        out.append(task)
    return out


def merge_intervals(intervals: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    if not intervals:
        return []
    sorted_intervals = sorted(intervals, key=lambda x: x[0])
    merged: list[tuple[datetime, datetime]] = [sorted_intervals[0]]
    for start, end in sorted_intervals[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def ceil_to_slot(dt_value: datetime, slot_minutes: int) -> datetime:
    minute_block = (dt_value.minute // slot_minutes) * slot_minutes
    floored = dt_value.replace(minute=minute_block, second=0, microsecond=0)
    if floored == dt_value.replace(second=0, microsecond=0):
        return floored
    return floored + timedelta(minutes=slot_minutes)


def first_overlap(
    intervals: list[tuple[datetime, datetime]],
    start: datetime,
    end: datetime,
) -> tuple[datetime, datetime] | None:
    for busy_start, busy_end in intervals:
        if busy_end <= start:
            continue
        if busy_start >= end:
            return None
        if busy_start < end and busy_end > start:
            return (busy_start, busy_end)
    return None


def schedule_tasks(
    cfg: AgendaConfig,
    target_date: date,
    events: list[CalendarEvent],
    tasks: list[GtdTaskBlock],
    busy_blocks: list[tuple[datetime, datetime]] | None = None,
) -> list[tuple[GtdTaskBlock, datetime]]:
    if not tasks:
        return []

    tz = local_tzinfo()
    busy = merge_intervals(
        [(event.start, event.end) for event in events] + (busy_blocks or [])
    )
    cursor = datetime.combine(target_date, time(cfg.day_start_hour, 0), tzinfo=tz)
    assignments: list[tuple[GtdTaskBlock, datetime]] = []
    slot = timedelta(minutes=cfg.task_slot_minutes)

    for task in tasks:
        attempts = 0
        task_duration = slot * max(1, task.duration_slots)
        while attempts < 2000:
            attempts += 1
            slot_end = cursor + task_duration
            overlap = first_overlap(busy, cursor, slot_end)
            if overlap is None:
                assignments.append((task, cursor))
                cursor = slot_end
                break
            cursor = ceil_to_slot(overlap[1], cfg.task_slot_minutes)
        else:
            assignments.append((task, cursor))
            cursor += task_duration
    return assignments


def build_agenda_items(
    events: list[CalendarEvent],
    fixed_blocks: list[FixedAgendaBlock],
    scheduled_tasks: list[tuple[GtdTaskBlock, datetime]],
) -> list[AgendaItem]:
    items: list[AgendaItem] = []
    for event in events:
        items.append(AgendaItem(at=event.start, lines=[event_line(event)], kind="event"))
    for fixed_block in fixed_blocks:
        items.append(
            AgendaItem(at=fixed_block.start, lines=fixed_block.lines, kind="fixed")
        )
    for task_block, when in scheduled_tasks:
        items.append(
            AgendaItem(
                at=when, lines=task_block.lines, kind="task", protected=task_block.protected
            )
        )

    kind_order = {"event": 0, "fixed": 0, "task": 1}
    items.sort(key=lambda item: (item.at, kind_order.get(item.kind, 99)))
    return items


def render_agenda(
    cfg: AgendaConfig,
    target_date: date,
    template_name: str,
    events: list[CalendarEvent],
    tasks: list[GtdTaskBlock],
    removals: list[Removal] | None = None,
    overlay_warnings: list[OverlayWarning] | None = None,
) -> str:
    path = template_path(template_name, cfg)
    if not path.exists():
        raise AgendaError(f"Template not found: {path}")

    lines = path.read_text(encoding="utf-8").splitlines()
    replace_header_date(lines, target_date)
    removals = removals or []

    def layout(tasks: list[GtdTaskBlock]) -> list[str]:
        insertion_idx = find_agenda_insertion_index(lines)
        fixed_blocks, floating_tasks = split_fixed_task_blocks(
            tasks,
            target_date,
            cfg.task_slot_minutes,
        )
        busy_blocks = [(block.start, block.end) for block in fixed_blocks]
        scheduled_tasks = schedule_tasks(
            cfg,
            target_date,
            events,
            floating_tasks,
            busy_blocks,
        )
        items = build_agenda_items(events, fixed_blocks, scheduled_tasks)
        tail_idx = insertion_idx
        if insertion_idx < len(lines) and not lines[insertion_idx].strip():
            tail_idx += 1

        output_lines = apply_removals(lines[:insertion_idx], removals)
        for item in items:
            output_lines.extend(item.lines if item.protected else apply_removals(item.lines, removals))
        output_lines.extend(apply_removals(lines[tail_idx:], removals))
        return output_lines

    # Lines rolled from under a routine go under the first line of that
    # routine; when the day has none, they are tasks like any other.
    anchored = [t for t in tasks if t.anchor]
    plain = [t for t in tasks if not t.anchor]
    keys = {routine_anchor(line) for line in layout(plain)} - {None}
    output_lines = layout(plain + [t for t in anchored if t.anchor not in keys])
    for task in anchored:
        if task.anchor in keys:
            output_lines = attach_under_routine(output_lines, task.anchor, task.lines)
    output_lines = insert_overlay_warnings(output_lines, overlay_warnings or [])
    return "\n".join(output_lines) + "\n\n"


def routine_anchor(line: str) -> str | None:
    """The routine key of a top-level checkbox line, or None."""
    match = journal.CHECKBOX_RE.match(line)
    if not match or match.group(1):
        return None
    return journal.routine_key(journal.normalize(line))


def attach_under_routine(lines: list[str], key: str, block: list[str]) -> list[str]:
    """`block` indented one step, last under the first top-level line with routine `key`."""
    for idx, line in enumerate(lines):
        if routine_anchor(line) == key:
            end = idx + 1
            while end < len(lines) and lines[end][:1] in (" ", "\t") and lines[end].strip():
                end += 1
            return lines[:end] + ["\t" + b for b in block] + lines[end:]
    return lines


def events_json(
    cfg: AgendaConfig,
    args: argparse.Namespace,
    target_date: date,
) -> str:
    """The day's events as the agenda writes them, as JSON: title, start and
    end (HH:MM), all_day and the agenda line. An event the active removal
    rules would take out of the agenda is left out."""
    additions_heading, removals_heading = cfg.resolved_overlay_headings()
    _, removals, _ = parse_overlays_with_warnings(
        cfg.gtd_path, additions_heading, removals_heading
    )
    active = active_removals(removals, target_date, args.override, args.no_named_sections)
    out = []
    for event in fetch_events(cfg, target_date, args.calendar):
        line = event_line(event)
        if not apply_removals([line], active):
            continue
        out.append(
            {
                "title": event.title,
                "start": event.start.strftime("%H:%M"),
                "end": event.end.strftime("%H:%M"),
                "all_day": event.all_day,
                "line": line,
            }
        )
    return json.dumps(out, ensure_ascii=False) + "\n"


def render_week_overview(
    cfg: AgendaConfig,
    args: argparse.Namespace,
    start: date,
    template_name: str,
) -> str:
    path = template_path(template_name, cfg)
    if not path.exists():
        raise AgendaError(f"Template not found: {path}")
    additions_heading, removals_heading = cfg.resolved_overlay_headings()
    additions, removals, overlay_warnings = parse_overlays_with_warnings(
        cfg.gtd_path, additions_heading, removals_heading
    )
    # Read-only: what the journal has ticked counts as done, but gtd.md is not touched.
    roots = read_gtd_tree(cfg)
    mark_ticked_in_journal(roots, journal.read_entries(cfg.journal_path), additions)
    days = [start + timedelta(days=offset) for offset in range(week_view.WEEK_DAYS)]
    events_by_day = {day: fetch_events(cfg, day, args.calendar) for day in days}
    plans = week_view.plan_week(
        start,
        events_by_day,
        path.read_text(encoding="utf-8").splitlines(),
        additions,
        removals,
        args.override,
        args.no_named_sections,
        roots,
    )
    text = week_view.render_week(
        plans,
        week_view.overdue_lines(start, additions, roots),
        cfg.language,
    )
    lines = insert_overlay_warnings(text.splitlines(), overlay_warnings)
    return "\n".join(lines) + "\n"


def main() -> int:
    cfg = load_config()
    args = parse_args(cfg)
    additions_heading, removals_heading = cfg.resolved_overlay_headings()
    if args.list_overrides:
        for name in list_section_names(cfg.gtd_path, additions_heading, removals_heading):
            sys.stdout.write(name + "\n")
        return 0
    today = date.today()
    if args.date:
        try:
            target_date = date.fromisoformat(args.date)
        except ValueError as exc:
            print(f"Error: invalid --date {args.date!r}: {exc}", file=sys.stderr)
            return 1
    else:
        target_date = today if args.today else today + timedelta(days=1)
    template_name = args.template or cfg.base_template

    if args.events:
        try:
            sys.stdout.write(events_json(cfg, args, target_date))
        except (AgendaError, gws.GwsError, FileNotFoundError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1
        return 0

    if args.week:
        try:
            sys.stdout.write(render_week_overview(cfg, args, target_date, template_name))
        except (AgendaError, gws.GwsError, FileNotFoundError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1
        return 0

    try:
        events = fetch_events(cfg, target_date, args.calendar)
        template_file = template_path(template_name, cfg)
        if not template_file.exists():
            raise AgendaError(f"Template not found: {template_file}")
        additions, removals, overlay_warnings = parse_overlays_with_warnings(
            cfg.gtd_path, additions_heading, removals_heading
        )
        entries = journal.read_entries(cfg.journal_path)
        roots = read_gtd_tree(cfg)
        to_tick = mark_ticked_in_journal(roots, entries, additions)
        if to_tick and cfg.gtd_path:
            ticked = tick_lines(cfg.gtd_path, to_tick)
            print(
                f"Ticked {len(ticked)} line(s) in gtd.md that the journal had done.",
                file=sys.stderr,
            )
        tasks = carried_tasks(cfg, entries, target_date, template_file, additions, roots)
        tasks += parse_gtd_week_tasks(cfg, target_date)
        tasks += due_tasks(roots, target_date)
        tasks = merge_tasks(tasks)
        for addition in active_additions(
            additions, target_date, args.override, args.no_named_sections
        ):
            if not is_dated(addition):
                tasks.append(GtdTaskBlock(lines=[addition.text], duration_slots=1))
        active_rems = active_removals(
            removals, target_date, args.override, args.no_named_sections
        )
        agenda = render_agenda(
            cfg=cfg,
            target_date=target_date,
            template_name=template_name,
            events=events,
            tasks=tasks,
            removals=active_rems,
            overlay_warnings=overlay_warnings,
        )
    except (AgendaError, gws.GwsError, FileNotFoundError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    sys.stdout.write(agenda)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
