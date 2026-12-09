import plistlib
import subprocess
import tempfile
import unittest
from pathlib import Path

from views import desktop


class DesktopViewsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.domain = str(Path(tmp.name) / "finder")

    def prefs(self):
        return plistlib.loads(
            subprocess.check_output(["/usr/bin/defaults", "export", self.domain, "-"])
        )

    def test_existing(self):
        original = {
            "DesktopViewSettings": {
                "GroupBy": "None",
                "IconViewSettings": {"iconSize": 72, "showItemInfo": True},
            },
            "Other": 3,
        }
        subprocess.run(
            ["/usr/bin/defaults", "import", self.domain, "-"],
            input=plistlib.dumps(original),
            check=True,
        )
        self.assertTrue(desktop(self.domain, True))
        self.assertEqual(self.prefs(), original)
        self.assertTrue(desktop(self.domain, False))
        self.assertFalse(desktop(self.domain, False))
        original["DesktopViewSettings"]["GroupBy"] = "Kind"
        original["DesktopViewSettings"]["IconViewSettings"]["arrangeBy"] = "dateAdded"
        self.assertEqual(self.prefs(), original)

    def test_fresh(self):
        self.assertTrue(desktop(self.domain, True))
        self.assertEqual(self.prefs(), {})
        self.assertTrue(desktop(self.domain, False))
        view = self.prefs()["DesktopViewSettings"]
        self.assertEqual(view["GroupBy"], "Kind")
        self.assertEqual(view["IconViewSettings"]["arrangeBy"], "dateAdded")
        self.assertTrue(
            {"iconSize", "textSize", "gridSpacing"} <= view["IconViewSettings"].keys()
        )
        self.assertFalse(desktop(self.domain, True))


if __name__ == "__main__":
    unittest.main()
