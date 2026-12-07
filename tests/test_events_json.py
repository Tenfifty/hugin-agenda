from __future__ import annotations

import argparse
import json
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from hugin_agenda import agenda
from hugin_agenda.agenda import CalendarEvent

TZ = datetime.now().astimezone().tzinfo


def at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 7, hour, minute, tzinfo=TZ)


class EventsJsonTests(unittest.TestCase):
    def test_events_as_the_agenda_writes_them_after_removals(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            gtd = Path(tmp) / "gtd.md"
            gtd.write_text("## Borttagningar\n- Lunchblock `{weekdays: [mon]}`\n", encoding="utf-8")
            cfg = SimpleNamespace(
                gtd_path=gtd,
                resolved_overlay_headings=lambda: ("Tillägg", "Borttagningar"),
            )
            args = argparse.Namespace(calendar="primary", override=None, no_named_sections=False)
            events = [
                CalendarEvent(title="Möte", start=at(14), end=at(15), all_day=False),
                CalendarEvent(title="Lunchblock", start=at(12), end=at(13), all_day=False),
            ]
            with mock.patch.object(agenda, "fetch_events", return_value=events):
                out = json.loads(agenda.events_json(cfg, args, date(2026, 12, 7)))
        self.assertEqual(
            out,
            [
                {
                    "title": "Möte",
                    "start": "14:00",
                    "end": "15:00",
                    "all_day": False,
                    "line": "- [ ] Möte *{14:00 - 15:00}*",
                }
            ],
        )


if __name__ == "__main__":
    unittest.main()
