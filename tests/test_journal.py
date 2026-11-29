from __future__ import annotations

import unittest
from datetime import date

from hugin_agenda.journal import (
    carry_over,
    is_generated,
    normalize,
    parse_entries,
    previous_entry,
    ticked,
)

JOURNAL = """\
# Journal 2026

## <2026-11-29 Sun>
:-)

### Agenda
- [x] Bastu
- [ ] Hugin 2.0
\t- [x] Var var jag?
\t- [ ] Designa
\t\t- [ ] Tangenter
\tEn anteckning
- [ ] Städa, 30m +23m
\t- [ ] Töm fågelmatare
\t- [x] Diska
- [ ] Stretch
- [ ] Kund - veckocheckin *{10:30 - 11:30}*
\t- [ ] Fråga om budget
- [ ] Kontakta Alex (27/11)
- [ ] Ring VVS (20/11)
- [ ] Schack *~{15:00}*
- [x] Klart med allt
\t- [x] Ett
- [ ] Köp padda [[padda-260526|Research]] ✅

### Annat
- [ ] Inte agenda

## <2026-11-28 Sat>
### Agenda
- [ ] Gammalt
- [x] Ring VVS
"""

ROUTINES = {"Bastu", "Städa, 30m", "Stretch"}
DATED = {"Ring VVS"}


class NormalizeTests(unittest.TestCase):
    def test_drops_checkbox_date_token_and_origin(self) -> None:
        self.assertEqual(normalize("- [x] Ring VVS (30/9)"), "Ring VVS")
        self.assertEqual(normalize("\t- [ ] Ring VVS `2026-09-30`"), "Ring VVS")
        self.assertEqual(normalize("- [ ] Ring `2026-09-30` VVS [[x|y]]"), "Ring VVS [[x|y]]")


class EntryTests(unittest.TestCase):
    def test_entries_and_previous(self) -> None:
        entries = parse_entries(JOURNAL)
        self.assertEqual([e.day for e in entries], [date(2026, 11, 29), date(2026, 11, 28)])
        self.assertEqual(previous_entry(entries, date(2026, 11, 30)).day, date(2026, 11, 29))
        self.assertEqual(previous_entry(entries, date(2026, 11, 29)).day, date(2026, 11, 28))
        self.assertIsNone(previous_entry(entries, date(2026, 11, 28)))

    def test_ticked_lists_agenda_lines_only(self) -> None:
        done = ticked(parse_entries(JOURNAL))
        self.assertIn((date(2026, 11, 29), "Bastu"), done)
        self.assertIn((date(2026, 11, 29), "Var var jag?"), done)
        self.assertIn((date(2026, 11, 28), "Ring VVS"), done)
        self.assertNotIn((date(2026, 11, 29), "Inte agenda"), done)


class GeneratedTests(unittest.TestCase):
    def test_event_routine_dated_and_annotated_routine(self) -> None:
        self.assertTrue(is_generated("- [ ] Möte *{10:30 - 11:30}*", ROUTINES, DATED))
        self.assertTrue(is_generated("- [ ] Stretch", ROUTINES, DATED))
        self.assertTrue(is_generated("- [ ] Ring VVS (20/11)", ROUTINES, DATED))
        self.assertTrue(is_generated("- [ ] Städa, 30m +23m", ROUTINES, DATED))

    def test_own_line_that_starts_like_a_routine_is_not_generated(self) -> None:
        self.assertFalse(is_generated("- [ ] Bastu med Lo", ROUTINES, DATED))
        self.assertFalse(is_generated("- [ ] Schack *~{15:00}*", ROUTINES, DATED))


class CarryOverTests(unittest.TestCase):
    def setUp(self) -> None:
        entry = parse_entries(JOURNAL)[0]
        self.blocks = carry_over(entry, ROUTINES, DATED)
        self.heads = [block[0] for block in self.blocks]

    def test_own_line_rolls_with_open_sub_items_and_notes(self) -> None:
        self.assertEqual(
            self.blocks[0],
            [
                "- [ ] Hugin 2.0 (29/11)",
                "\t- [ ] Designa",
                "\t\t- [ ] Tangenter",
                "\tEn anteckning",
            ],
        )

    def test_open_sub_items_of_generated_lines_roll_on_their_own(self) -> None:
        self.assertIn("- [ ] Töm fågelmatare (29/11)", self.heads)
        self.assertIn("- [ ] Fråga om budget (29/11)", self.heads)
        self.assertNotIn("- [ ] Diska (29/11)", self.heads)

    def test_generated_lines_do_not_roll(self) -> None:
        joined = "\n".join(self.heads)
        self.assertNotIn("Stretch", joined)
        self.assertNotIn("Städa", joined)
        self.assertNotIn("veckocheckin", joined)
        self.assertNotIn("Ring VVS", joined)

    def test_origin_date_is_kept_and_own_time_dropped(self) -> None:
        self.assertIn("- [ ] Kontakta Alex (27/11)", self.heads)
        self.assertIn("- [ ] Schack (29/11)", self.heads)

    def test_finished_block_and_other_sections_stay(self) -> None:
        joined = "\n".join(self.heads)
        self.assertNotIn("Klart med allt", joined)
        self.assertNotIn("Inte agenda", joined)

    def test_origin_goes_before_a_research_marker(self) -> None:
        self.assertIn("- [ ] Köp padda (29/11) [[padda-260526|Research]] ✅", self.heads)


if __name__ == "__main__":
    unittest.main()
