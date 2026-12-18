import json
import pathlib
import plistlib
import subprocess
import unittest
import uuid


ROOT = pathlib.Path(__file__).resolve().parent
SETTINGS = json.loads((ROOT / 'settings.json').read_bytes())
THEMES = json.loads((ROOT / 'themes.json').read_bytes())
KEY = 'Workspace.customThemes'


class RexPreferences(unittest.TestCase):
    def setUp(self):
        self.domain = 'org.dotfiles.test.rex.' + uuid.uuid4().hex
        self.addCleanup(subprocess.run, ['/usr/bin/defaults', 'delete', self.domain], capture_output=True)

    def apply(self, check=True):
        return subprocess.run(['/usr/bin/swift', ROOT / 'apply.swift', self.domain], check=check, capture_output=True)

    def read(self):
        return plistlib.loads(subprocess.check_output(['/usr/bin/defaults', 'export', self.domain, '-']))

    def seed(self, values):
        subprocess.run(['/usr/bin/defaults', 'import', self.domain, '-'], input=plistlib.dumps(values), check=True)

    def test_fresh(self):
        self.apply()
        values = self.read()
        self.assertEqual(json.loads(values.pop(KEY)), THEMES)
        activity = 'Workspace.programActivityStatusPreferences'
        self.assertIsInstance(values[activity], bytes)
        values[activity] = json.loads(values[activity])
        self.assertEqual(values, SETTINGS)
        for key in values:
            self.assertIs(type(values[key]), type(SETTINGS[key]), key)
        ids = {t['appearance']: t['id'] for t in THEMES}
        for mode in ('light', 'dark'):
            self.assertEqual(ids[mode], values[f'Workspace.{mode}ThemeID'])

    def test_merge_and_repeat(self):
        other = dict(THEMES[0], id='custom-fixture', name='Local theme')
        old = dict(THEMES[1], name='Previous dark theme')
        self.seed({KEY: json.dumps([old, other]).encode(), 'Workspace.openWindows': b'untouched'})
        self.apply()
        once = self.read()
        self.assertEqual(json.loads(once[KEY]), [other, *THEMES])
        self.assertEqual(once['Workspace.openWindows'], b'untouched')
        self.apply()
        self.assertEqual(self.read(), once)

    def test_unrecognized_theme_storage_is_not_replaced(self):
        original = {KEY: b'not-json', 'Workspace.terminalFontName': 'Local font'}
        self.seed(original)
        self.assertNotEqual(self.apply(check=False).returncode, 0)
        self.assertEqual(self.read(), original)


if __name__ == '__main__':
    unittest.main()
