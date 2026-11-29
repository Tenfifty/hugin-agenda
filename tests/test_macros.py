from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

HARNESS = Path(__file__).parent / "macros_harness.js"


@unittest.skipUnless(shutil.which("node"), "node is needed to run the QuickAdd macros")
class MacroTests(unittest.TestCase):
    def test_macros_against_a_fake_vault(self) -> None:
        result = subprocess.run(
            ["node", str(HARNESS)], capture_output=True, text=True, timeout=60
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
