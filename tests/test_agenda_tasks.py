from __future__ import annotations

import tempfile
import unittest
from datetime import date
from pathlib import Path

from hugin_agenda.agenda import (
    carried_tasks,
    due_tasks,
    mark_ticked_in_journal,
)
from hugin_agenda.config import AgendaConfig
from hugin_agenda.journal import parse_entries
from hugin_agenda.overlays import parse_overlays
from hugin_agenda.sync_gtd_checkbox import sync_gtd_checkbox_line, tick_lines

GTD = """\
# GTD
## Inkorg
- [ ] Granska manus `2026-12-01` [[Boken - nuläge|Boken]]
## Soon
- [ ] Hugin-föredrag `2026-12-03`
\t- [ ] Underpunkt med datum `2026-11-20`
- [ ] Utan datum
- [x] Redan klar `2026-11-25`
## Tillägg
- [ ] Kolla torrboll `2026-11-20`
- [ ] Mitt i raden `2026-11-28` [[not]]
- [ ] Återvinn glas `{every_n_days_from: [2026-06-17, 28]}`
### Kontor `{weekdays: [mon, thu]}`
- [ ] Fika *~{15:00 - 15:30}*
"""

JOURNAL = """\
## <2026-11-29 Sun>
### Agenda
- [x] Kolla torrboll (20/11)
- [ ] Mitt i raden [[not]] (28/11)
- [ ] Återvinn glas
- [ ] Eget ärende
- [ ] Fika *~{15:00 - 15:30}*
"""

TEMPLATE = """\
## <date>
### Agenda
- [ ] HK + fukt

- [ ] Bastu
"""


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.gtd = self.dir / "gtd.md"
        self.gtd.write_text(GTD, encoding="utf-8")
        self.template = self.dir / "agenda_base.md"
        self.template.write_text(TEMPLATE, encoding="utf-8")
        self.cfg = AgendaConfig.from_merged(
            {"language": "sv", "agenda": {"gtd_path": str(self.gtd), "templates_dir": str(self.dir)}}
        )
        self.additions, _ = parse_overlays(self.gtd, "Tillägg", "Borttagningar")
        self.entries = parse_entries(JOURNAL)


class DatedAnywhereTests(Base):
    def test_dates_are_read_in_every_section_and_position(self) -> None:
        dated = {a.text for a in self.additions if set(a.rule.raw) == {"dates"}}
        self.assertEqual(
            dated,
            {
                "- [ ] Granska manus [[Boken - nuläge|Boken]]",
                "- [ ] Hugin-föredrag",
                "- [ ] Underpunkt med datum",
                "- [ ] Redan klar",
                "- [ ] Kolla torrboll",
                "- [ ] Mitt i raden [[not]]",
            },
        )

    def test_due_from_its_date_until_ticked_with_origin_when_late(self) -> None:
        lines = [t.lines[0] for t in due_tasks(self.additions, date(2026, 12, 1))]
        self.assertEqual(
            lines,
            [
                "- [ ] Kolla torrboll (20/11)",
                "- [ ] Underpunkt med datum (20/11)",
                "- [ ] Mitt i raden [[not]] (28/11)",
                "- [ ] Granska manus [[Boken - nuläge|Boken]]",
            ],
        )

    def test_not_due_before_its_date(self) -> None:
        lines = [t.lines[0] for t in due_tasks(self.additions, date(2026, 11, 19))]
        self.assertEqual(lines, [])


class JournalSyncTests(Base):
    def test_journal_tick_closes_the_dated_line_in_gtd(self) -> None:
        to_tick = mark_ticked_in_journal(self.additions, self.entries)
        self.assertEqual(list(to_tick.values()), ["Kolla torrboll"])
        self.assertEqual(len(tick_lines(self.gtd, to_tick)), 1)
        self.assertIn("- [x] Kolla torrboll `2026-11-20`", self.gtd.read_text(encoding="utf-8"))
        lines = [t.lines[0] for t in due_tasks(self.additions, date(2026, 11, 30))]
        self.assertNotIn("- [ ] Kolla torrboll (20/11)", lines)

    def test_tick_older_than_the_date_does_not_count(self) -> None:
        old = parse_entries("## <2026-11-10 Tue>\n### Agenda\n- [x] Kolla torrboll\n")
        self.assertEqual(mark_ticked_in_journal(self.additions, old), {})

    def test_tick_lines_leaves_a_changed_line_alone(self) -> None:
        self.assertEqual(tick_lines(self.gtd, {3: "Något annat"}), [])

    def test_hotkey_sync_matches_despite_date_and_origin(self) -> None:
        excluded = {"Tillägg", "Borttagningar"}
        result = sync_gtd_checkbox_line(self.gtd, "- [x] Mitt i raden [[not]] (28/11)", excluded)
        self.assertEqual(result.status, "updated")
        result = sync_gtd_checkbox_line(self.gtd, "- [x] Hugin-föredrag", excluded)
        self.assertEqual(result.status, "updated")
        text = self.gtd.read_text(encoding="utf-8")
        self.assertIn("- [x] Mitt i raden `2026-11-28` [[not]]", text)
        self.assertIn("- [x] Hugin-föredrag `2026-12-03`", text)

    def test_hotkey_sync_never_ticks_a_routine_rule(self) -> None:
        result = sync_gtd_checkbox_line(
            self.gtd, "- [x] Återvinn glas", {"Tillägg", "Borttagningar"}
        )
        self.assertEqual(result.status, "no-match")


class CarriedTests(Base):
    def test_only_the_users_own_line_rolls(self) -> None:
        tasks = carried_tasks(
            self.cfg, self.entries, date(2026, 11, 30), self.template, self.additions
        )
        self.assertEqual([t.lines for t in tasks], [["- [ ] Eget ärende (29/11)"]])
        self.assertTrue(tasks[0].protected)

    def test_nothing_rolls_without_an_earlier_entry(self) -> None:
        tasks = carried_tasks(
            self.cfg, self.entries, date(2026, 11, 29), self.template, self.additions
        )
        self.assertEqual(tasks, [])


if __name__ == "__main__":
    unittest.main()
