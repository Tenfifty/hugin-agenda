from __future__ import annotations

import tempfile
import unittest
from datetime import date
from pathlib import Path

from hugin_agenda.agenda import (
    carried_tasks,
    due_tasks,
    mark_ticked_in_journal,
    merge_tasks,
    render_agenda,
)
from hugin_agenda import gtd_tree
from hugin_agenda.config import AgendaConfig
from hugin_agenda.journal import parse_entries
from hugin_agenda.overlays import Removal, Rule, parse_overlays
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

OVERLAYS = {"Tillägg", "Borttagningar"}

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
        self.roots = gtd_tree.read(self.gtd, OVERLAYS)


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
        blocks = [t.lines for t in due_tasks(self.roots, date(2026, 12, 1))]
        self.assertEqual(
            blocks,
            [
                ["- [ ] Hugin-föredrag", "\t- [ ] Underpunkt med datum (20/11)"],
                ["- [ ] Kolla torrboll (20/11)"],
                ["- [ ] Mitt i raden [[not]] (28/11)"],
                ["- [ ] Granska manus [[Boken - nuläge|Boken]]"],
            ],
        )

    def test_not_due_before_its_date(self) -> None:
        lines = [t.lines[0] for t in due_tasks(self.roots, date(2026, 11, 19))]
        self.assertEqual(lines, [])


class JournalSyncTests(Base):
    def test_journal_tick_closes_the_dated_line_in_gtd(self) -> None:
        to_tick = mark_ticked_in_journal(self.roots, self.entries, self.additions)
        self.assertEqual(list(to_tick.values()), ["Kolla torrboll"])
        self.assertEqual(len(tick_lines(self.gtd, to_tick)), 1)
        self.assertIn("- [x] Kolla torrboll `2026-11-20`", self.gtd.read_text(encoding="utf-8"))
        lines = [t.lines[0] for t in due_tasks(self.roots, date(2026, 11, 30))]
        self.assertNotIn("- [ ] Kolla torrboll (20/11)", lines)

    def test_tick_older_than_the_date_does_not_count(self) -> None:
        old = parse_entries("## <2026-11-10 Tue>\n### Agenda\n- [x] Kolla torrboll\n")
        self.assertEqual(mark_ticked_in_journal(self.roots, old), {})

    def test_tick_lines_leaves_a_changed_line_alone(self) -> None:
        self.assertEqual(tick_lines(self.gtd, {3: "Något annat"}), [])

    def test_hotkey_sync_matches_despite_date_and_origin(self) -> None:
        excluded = {"Tillägg", "Borttagningar"}
        result = sync_gtd_checkbox_line(self.gtd, "- [x] Mitt i raden [[not]] (28/11)", excluded)
        self.assertEqual(result.status, "updated")
        result = sync_gtd_checkbox_line(self.gtd, "- [x] Hugin-föredrag", excluded)
        self.assertEqual(result.status, "open-children")
        result = sync_gtd_checkbox_line(self.gtd, "- [x] Underpunkt med datum (20/11)", excluded)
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
            self.cfg, self.entries, date(2026, 11, 30), self.template, self.additions,
            self.roots,
        )
        self.assertEqual([t.lines for t in tasks], [["- [ ] Eget ärende (29/11)"]])
        self.assertTrue(tasks[0].protected)

    def test_nothing_rolls_without_an_earlier_entry(self) -> None:
        tasks = carried_tasks(
            self.cfg, self.entries, date(2026, 11, 29), self.template, self.additions,
            self.roots,
        )
        self.assertEqual(tasks, [])


TREE_GTD = """\
## Soon
- [ ] AKA-rapportering `2026-12-01`
\t- [ ] Fråga alla i AKA
\t\t- [ ] Anteckning-lös underpunkt
\t\t- en anteckning
\t- [x] Redan gjord
\t- [ ] Skicka till Benjamin `2026-12-04`
- [ ] Hugin 2.0
\t- [ ] Testa Claude Work
\t- [ ] Har jag något mer att implementera? `2026-12-01`
\t\t- [ ] Infodelning?
\t- [ ] Skriv utkast `2026-12-01`
\t- [ ] Färdigställ föredrag `2026-12-02`
- [ ] Projekt `2026-12-05`
\t- [ ] Tidigare steg `2026-11-30`
\t- [ ] Senare steg
- [ ] Utan datum
\t- [ ] Inte heller
"""


class TreeBase(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.gtd = self.dir / "gtd.md"
        self.gtd.write_text(TREE_GTD, encoding="utf-8")

    def roots(self) -> list[gtd_tree.Node]:
        return gtd_tree.read(self.gtd, OVERLAYS)

    def blocks(self, day: date, entries=()) -> list[list[str]]:
        roots = self.roots()
        mark_ticked_in_journal(roots, list(entries))
        return [t.lines for t in due_tasks(roots, day)]


class InheritedDateTests(TreeBase):
    def test_sub_items_inherit_and_parents_come_as_structure(self) -> None:
        self.assertEqual(
            self.blocks(date(2026, 12, 1)),
            [
                ["- [ ] Projekt", "\t- [ ] Tidigare steg (30/11)"],
                [
                    "- [ ] AKA-rapportering",
                    "\t- [ ] Fråga alla i AKA",
                    "\t\t- [ ] Anteckning-lös underpunkt",
                    "\t\t- en anteckning",
                ],
                [
                    "- [ ] Hugin 2.0",
                    "\t- [ ] Har jag något mer att implementera?",
                    "\t\t- [ ] Infodelning?",
                    "\t- [ ] Skriv utkast",
                ],
            ],
        )

    def test_a_later_date_on_a_sub_item_holds_it_back(self) -> None:
        blocks = self.blocks(date(2026, 12, 4))
        aka = next(b for b in blocks if b[0].startswith("- [ ] AKA"))
        self.assertEqual(aka[0], "- [ ] AKA-rapportering (1/12)")
        self.assertIn("\t- [ ] Skicka till Benjamin", aka)

    def test_parent_date_reached_brings_the_rest(self) -> None:
        blocks = self.blocks(date(2026, 12, 5))
        projekt = next(b for b in blocks if b[0].startswith("- [ ] Projekt"))
        self.assertEqual(
            projekt,
            ["- [ ] Projekt", "\t- [ ] Tidigare steg (30/11)", "\t- [ ] Senare steg"],
        )


class TreeTickTests(TreeBase):
    def test_parent_ticked_with_untransferred_sub_items_stays_open(self) -> None:
        entries = parse_entries(
            "## <2026-12-01 Tue>\n### Agenda\n"
            "- [x] Hugin 2.0\n"
            "\t- [x] Har jag något mer att implementera?\n"
            "\t\t- [x] Infodelning?\n"
            "\t- [x] Skriv utkast\n"
        )
        roots = self.roots()
        to_tick = mark_ticked_in_journal(roots, entries)
        self.assertEqual(
            sorted(to_tick.values()),
            ["Har jag något mer att implementera?", "Infodelning?", "Skriv utkast"],
        )
        tick_lines(self.gtd, to_tick)
        text = self.gtd.read_text(encoding="utf-8")
        self.assertIn("- [ ] Hugin 2.0", text)
        self.assertIn("\t- [ ] Testa Claude Work", text)
        # The next day only the newly due sub-item comes, under its parent.
        hugin = [b for b in self.blocks(date(2026, 12, 2), entries) if b[0] == "- [ ] Hugin 2.0"]
        self.assertEqual(hugin, [["- [ ] Hugin 2.0", "\t- [ ] Färdigställ föredrag"]])

    def test_dated_parent_ticked_early_is_only_structure_until_closed(self) -> None:
        entries = parse_entries(
            "## <2026-12-01 Tue>\n### Agenda\n"
            "- [x] AKA-rapportering\n"
            "\t- [x] Fråga alla i AKA\n"
            "\t\t- [x] Anteckning-lös underpunkt\n"
        )
        roots = self.roots()
        to_tick = mark_ticked_in_journal(roots, entries)
        self.assertNotIn("AKA-rapportering", to_tick.values())
        self.assertFalse(any(b[0].startswith("- [ ] AKA") for b in self.blocks(date(2026, 12, 3), entries)))
        aka = [b for b in self.blocks(date(2026, 12, 4), entries) if b[0].startswith("- [ ] AKA")]
        self.assertEqual(aka, [["- [ ] AKA-rapportering", "\t- [ ] Skicka till Benjamin"]])
        # Ticking the last open line closes the parent too.
        entries += parse_entries(
            "## <2026-12-04 Fri>\n### Agenda\n"
            "- [x] AKA-rapportering\n\t- [x] Skicka till Benjamin\n"
        )
        to_tick = mark_ticked_in_journal(self.roots(), entries)
        self.assertIn("AKA-rapportering", to_tick.values())
        self.assertIn("Skicka till Benjamin", to_tick.values())

    def test_same_text_under_two_parents_needs_the_same_parent(self) -> None:
        self.gtd.write_text(
            "## Soon\n- [ ] A `2026-12-01`\n\t- [ ] Budget\n- [ ] B `2026-12-01`\n\t- [ ] Budget\n",
            encoding="utf-8",
        )
        entries = parse_entries("## <2026-12-01 Tue>\n### Agenda\n- [ ] A\n\t- [x] Budget\n")
        self.assertEqual(mark_ticked_in_journal(self.roots(), entries), {3: "Budget"})

    def test_hotkey_does_not_tick_a_parent_with_open_sub_items(self) -> None:
        result = sync_gtd_checkbox_line(self.gtd, "- [x] Hugin 2.0", OVERLAYS)
        self.assertEqual(result.status, "open-children")
        self.assertIn("- [ ] Hugin 2.0", self.gtd.read_text(encoding="utf-8"))


class TreeCarryTests(TreeBase):
    def test_generated_sub_items_do_not_roll_but_own_ones_do(self) -> None:
        template = self.dir / "agenda_base.md"
        template.write_text("## <date>\n### Agenda\n", encoding="utf-8")
        cfg = AgendaConfig.from_merged(
            {"language": "sv", "agenda": {"gtd_path": str(self.gtd), "templates_dir": str(self.dir)}}
        )
        entries = parse_entries(
            "## <2026-12-01 Tue>\n### Agenda\n"
            "- [ ] Hugin 2.0\n"
            "\t- [ ] Skriv utkast\n"
            "\t\t- [ ] Egen detalj\n"
        )
        roots = self.roots()
        tasks = carried_tasks(cfg, entries, date(2026, 12, 2), template, [], roots)
        self.assertEqual(
            [t.lines for t in tasks],
            [["- [ ] Hugin 2.0", "\t- [ ] Skriv utkast", "\t\t- [ ] Egen detalj (1/12)"]],
        )
        merged = merge_tasks(tasks + due_tasks(roots, date(2026, 12, 2)))
        hugin = [t.lines for t in merged if t.lines[0] == "- [ ] Hugin 2.0"]
        self.assertEqual(
            hugin,
            [[
                "- [ ] Hugin 2.0",
                "\t- [ ] Har jag något mer att implementera? (1/12)",
                "\t\t- [ ] Infodelning?",
                "\t- [ ] Skriv utkast (1/12)",
                "\t\t- [ ] Egen detalj (1/12)",
                "\t- [ ] Färdigställ föredrag",
            ]],
        )

    def test_own_sub_item_under_a_routine_rolls_alone(self) -> None:
        template = self.dir / "agenda_base.md"
        template.write_text("## <date>\n### Agenda\n- [ ] Städa, 30m\n", encoding="utf-8")
        cfg = AgendaConfig.from_merged(
            {"language": "sv", "agenda": {"gtd_path": str(self.gtd), "templates_dir": str(self.dir)}}
        )
        entries = parse_entries(
            "## <2026-12-01 Tue>\n### Agenda\n- [ ] Städa, 30m\n\t- [ ] Diska\n"
        )
        tasks = carried_tasks(cfg, entries, date(2026, 12, 2), template, [], self.roots())
        self.assertEqual([t.lines for t in tasks], [["- [ ] Diska (1/12)"]])


class RoutineAnchorTests(unittest.TestCase):
    """Own sub-items under a routine roll to the first line of the same routine."""

    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.gtd = self.dir / "gtd.md"
        self.gtd.write_text("## Soon\n", encoding="utf-8")
        self.cfg = AgendaConfig.from_merged(
            {"language": "sv", "agenda": {"gtd_path": str(self.gtd), "templates_dir": str(self.dir)}}
        )
        self.entries = parse_entries(
            "## <2026-12-01 Tue>\n### Agenda\n"
            "- [x] Stretch\n"
            "- [ ] Städa, 30m +5m\n"
            "\t- [x] Mer julpynt\n"
            "\t- [ ] Diska\n"
            "\t\t- [ ] Stora kastrullen\n"
            "- [ ] Eget\n"
        )

    def render(self, template: str, removals=None) -> str:
        path = self.dir / "agenda_base.md"
        path.write_text(template, encoding="utf-8")
        tasks = carried_tasks(self.cfg, self.entries, date(2026, 12, 2), path, [], [])
        return render_agenda(self.cfg, date(2026, 12, 2), "base", [], tasks, removals)

    def test_goes_under_the_first_line_whatever_its_duration(self) -> None:
        text = self.render(
            "## <date>\n### Agenda\n- [ ] Stretch\n- [ ] Städa, 20m\n- [ ] Städa, 30m\n- [ ] Bastu\n"
        )
        self.assertIn(
            "- [ ] Städa, 20m\n\t- [ ] Diska (1/12)\n\t\t- [ ] Stora kastrullen\n- [ ] Städa, 30m\n",
            text,
        )
        self.assertNotIn("Mer julpynt", text)
        self.assertIn("- [ ] Eget (1/12)", text)

    def test_without_the_routine_it_rolls_as_a_line_of_its_own(self) -> None:
        removal = Removal(pattern="Städa, 30m", rule=Rule({}))
        text = self.render("## <date>\n### Agenda\n- [ ] Stretch\n- [ ] Städa, 30m\n", [removal])
        self.assertNotIn("Städa", text)
        self.assertIn("- [ ] Diska (1/12)\n\t- [ ] Stora kastrullen", text)


if __name__ == "__main__":
    unittest.main()
