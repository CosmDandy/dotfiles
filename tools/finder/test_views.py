import plistlib
import subprocess
import tempfile
import unittest
from pathlib import Path

from ds_store import DSStore
from ds_store.buddy import BuddyError
from ds_store.store import codecs
from views import desktop, folder_views


class FinderViewsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.store = str(self.home / ".DS_Store")
        codecs.clear()

    def test_desktop_preferences(self):
        domain = str(self.home / "finder")
        view = {"IconViewSettings": {"iconSize": 64}, "GroupBy": "None"}
        subprocess.run(
            [
                "/usr/bin/defaults",
                "write",
                domain,
                "DesktopViewSettings",
                plistlib.dumps(view).decode(),
            ],
            check=True,
        )
        self.assertTrue(desktop(domain, True))
        self.assertTrue(desktop(domain, False))
        self.assertFalse(desktop(domain, False))
        prefs = plistlib.loads(
            subprocess.check_output(["/usr/bin/defaults", "export", domain, "-"])
        )
        self.assertEqual(
            prefs["DesktopViewSettings"],
            {
                "GroupBy": "Kind",
                "IconViewSettings": {"iconSize": 64, "arrangeBy": "dateAdded"},
            },
        )

    def test_fresh_home(self):
        self.assertTrue(folder_views(self.home, True))
        self.assertFalse(Path(self.store).exists())
        self.assertTrue(folder_views(self.home, False))
        with DSStore.open(self.store, "r") as db:
            for name in ("Desktop", "Downloads"):
                self.assertEqual(db[name]["vstl"], (b"type", b"icnv"))
                self.assertEqual(
                    plistlib.loads(db[name]["icvp"][1])["arrangeBy"], "dateAdded"
                )
                self.assertEqual(
                    plistlib.loads(db[name]["lsvp"][1])["sortColumn"], "dateAdded"
                )
        before = Path(self.store).stat()
        self.assertFalse(folder_views(self.home, False))
        self.assertEqual(Path(self.store).stat().st_mtime_ns, before.st_mtime_ns)

    def test_invalid_store_is_not_replaced(self):
        path = Path(self.store)
        path.write_bytes(b"not a Finder database" * 10)
        with self.assertRaises(BuddyError):
            folder_views(self.home, False)
        self.assertEqual(path.read_bytes(), b"not a Finder database" * 10)

    def test_existing_views(self):
        options = {"sortColumn": "name", "columns": ["name", "size"]}
        opaque = (b"blob", bytes(range(32)))
        with DSStore.open(self.store, "w+") as db:
            db["Desktop"]["vstl"] = (b"type", b"Nlsv")
            db["Downloads"]["lsvC"] = (b"blob", plistlib.dumps(options))
            db["Documents"]["Iloc"] = opaque
        before = Path(self.store).read_bytes()
        self.assertTrue(folder_views(self.home, True))
        self.assertEqual(before, Path(self.store).read_bytes())
        self.assertTrue(folder_views(self.home, False))
        with DSStore.open(self.store, "r") as db:
            self.assertEqual(db["Desktop"]["vstl"], (b"type", b"Nlsv"))
            self.assertEqual(db["Documents"]["Iloc"], opaque)
            self.assertEqual(
                plistlib.loads(db["Downloads"]["lsvC"][1]),
                {**options, "sortColumn": "dateAdded"},
            )


if __name__ == "__main__":
    unittest.main()
