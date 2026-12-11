import pathlib
import plistlib
import runpy
import subprocess
import unittest
import uuid
from unittest.mock import patch


helper = runpy.run_path(str(pathlib.Path(__file__).with_name('enable-layouts.py')))
enable, configure = helper['enable'], helper['configure']
abc, graphite, russian = (252, 'ABC'), (-12172, 'Russian'), (19456, 'Russian')


class Layouts(unittest.TestCase):
    def setUp(self):
        self.domain = 'org.dotfiles.test.inputs.' + uuid.uuid4().hex
        self.addCleanup(subprocess.run, ['/usr/bin/defaults', 'delete', self.domain], capture_output=True)

    def read(self):
        return plistlib.loads(subprocess.check_output(['/usr/bin/defaults', 'export', self.domain, '-']))

    def seed(self, prefs):
        subprocess.run(['/usr/bin/defaults', 'import', self.domain, '-'], input=plistlib.dumps(prefs), check=True)

    def test_fresh_mini(self):
        configure(self.domain, ['--graphite'])
        self.assertEqual(self.read()['AppleEnabledInputSources'], [
            {'InputSourceKind': 'Keyboard Layout', 'KeyboardLayout ID': number, 'KeyboardLayout Name': name}
            for number, name in (abc, graphite)
        ])

    def test_existing_sources_and_selection(self):
        existing = [{ 'InputSourceKind': 'Non Keyboard Input Method', 'metadata': b'local' },
                    { 'InputSourceKind': 'Keyboard Layout', 'KeyboardLayout ID': 19456, 'KeyboardLayout Name': 'Russian', 'extra': [] }]
        state = {'AppleEnabledInputSources': existing, 'AppleSelectedInputSources': existing[1:]}
        self.seed(state)
        enable(self.domain, [abc, graphite, russian])
        prefs = self.read()
        self.assertEqual(prefs['AppleSelectedInputSources'], state['AppleSelectedInputSources'])
        self.assertEqual(prefs['AppleEnabledInputSources'][:2], existing)
        self.assertEqual([x['KeyboardLayout ID'] for x in prefs['AppleEnabledInputSources'][1:]], [19456, 252, -12172])
        with patch('subprocess.run', wraps=subprocess.run) as calls:
            enable(self.domain, [abc, graphite, russian])
        self.assertFalse(any('write' in call.args[0] for call in calls.call_args_list))

    def test_without_graphite(self):
        configure(self.domain, [])
        self.assertEqual([s['KeyboardLayout ID'] for s in self.read()['AppleEnabledInputSources']], [252])
        configure(self.domain, ['--apple-russian'])
        self.assertEqual([s['KeyboardLayout ID'] for s in self.read()['AppleEnabledInputSources']], [252, 19456])

    def test_fresh_macbook(self):
        configure(self.domain, ['--graphite', '--apple-russian'])
        self.assertEqual([s['KeyboardLayout ID'] for s in self.read()['AppleEnabledInputSources']], [252, -12172, 19456])

    def test_malformed_state(self):
        self.seed({'AppleEnabledInputSources': 'unexpected'})
        with self.assertRaises(ValueError):
            enable(self.domain, [abc, graphite])
        self.assertEqual(self.read(), {'AppleEnabledInputSources': 'unexpected'})


if __name__ == '__main__':
    unittest.main()
