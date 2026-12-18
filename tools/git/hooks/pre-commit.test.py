import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


HOOK = Path(__file__).with_name('pre-commit').resolve()
SCAN = ['gitleaks', 'protect', '--staged', '--no-banner']
DIFF = ['git', 'diff', '--cached', '--name-only', '--diff-filter=ACM', '-z']
STUB = r'''#!/bin/sh
name=${0##*/}
printf '%s\0' "$name" "$@" '' >>"$HOME/log"
if [ "$name" = git ]; then
  if [ "$1" = "$FAIL" ]; then
    printf 'sops:\npartial.sops.yaml\0'
    exit 42
  fi
  exec "$GIT" "$@"
fi
if [ "$name" = stylua ] || [ "$name" = nixfmt ]; then
  shift
  for path do
    grep -qx working "$path" || exit 43
  done
fi
[ "$name" != "$FAIL" ] || exit 42
'''


class PreCommit(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.repo = self.home / 'repo'
        self.bin = self.home / 'bin'
        self.tmp = self.home / 'tmp'
        for path in (self.repo, self.bin, self.tmp):
            path.mkdir()
        for tool in ('grep', 'mktemp', 'rm'):
            (self.bin / tool).symlink_to(shutil.which(tool))
        for tool in ('git', 'gitleaks', 'zizmor', 'stylua', 'nixfmt'):
            path = self.bin / tool
            path.write_text(STUB)
            path.chmod(0o700)
        self.env = dict(HOME=str(self.home), TMPDIR=str(self.tmp), PATH=str(self.bin),
                        GIT=shutil.which('git'), GIT_CONFIG_NOSYSTEM='1')
        self.git('init', '-q', '--template=')
        self.git('config', '--local', 'core.hooksPath', '/dev/null')

    def git(self, *args):
        subprocess.run([self.env['GIT'], *args], env=self.env, cwd=self.repo, check=True)

    def stage(self, name, content='index'):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content + '\n')
        self.git('add', '--', name)
        path.write_text('working\n')

    def check(self, status, calls, *messages, **env):
        log = self.home / 'log'
        log.write_bytes(b'')
        result = subprocess.run([shutil.which('bash'), HOOK], cwd=self.repo,
                                env={**self.env, **env}, capture_output=True, text=True)
        self.assertEqual(result.returncode, status, result.stderr)
        actual = [line.split('\0') for line in log.read_text().split('\0\0') if line]
        self.assertEqual(actual, calls, result.stderr)
        for message in messages:
            self.assertIn(message, result.stderr)
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_listing(self):
        self.check(0, [SCAN, DIFF])
        self.stage('plain')
        self.check(0, [SCAN, DIFF])
        self.check(1, [SCAN, DIFF], 'индекса', FAIL='diff')
        self.check(1, [SCAN], TMPDIR=str(self.home / 'missing'))
        self.check(1, [SCAN], FAIL='gitleaks')
        (self.bin / 'gitleaks').unlink()
        self.check(1, [], 'gitleaks не найден')
        self.check(0, [], 'GITLEAKS_SKIP=1', GITLEAKS_SKIP='1')

    def test_index(self):
        name = '-secret space\n.sops.json'
        self.stage('.sops.yaml')
        self.stage('nested/.sops.yml')
        self.stage(name, 'sops: metadata')
        calls = [SCAN, DIFF, ['git', 'show', ':0:' + name, '--']]
        self.check(0, calls)
        self.check(1, calls, 'не зашифрован', FAIL='show')
        self.stage(name)
        (self.repo / name).write_text('sops: metadata\n')
        self.stage('keys.txt')
        self.check(1, calls, 'не зашифрован')

    def test_names(self):
        for suffix in ('example', 'sample', 'tpl', 'j2', 'tmpl'):
            self.stage('.env.' + suffix)
        self.check(0, [SCAN, DIFF])
        self.stage('private dir\n/.env.sops.yml', 'sops:')
        self.stage('state.tfstate.lua')
        calls = [SCAN, DIFF, ['git', 'show', ':0:private dir\n/.env.sops.yml', '--']]
        self.check(1, calls, '.env.sops.yml', 'state.tfstate.lua')
        self.check(0, calls + [['stylua', '--check', 'state.tfstate.lua']],
                   'UNSAFE_FILES_OK=1', UNSAFE_FILES_OK='1')

    def test_tools(self):
        workflow = '.github/workflows/test *\n.yaml'
        for name in (workflow, '-a.lua', 'b [1].lua', '-x\n.nix'):
            self.stage(name)
        calls = [SCAN, DIFF, ['zizmor', '--offline', '--quiet', workflow],
                 ['stylua', '--check', './-a.lua', 'b [1].lua'],
                 ['nixfmt', '--check', './-x\n.nix']]
        self.check(0, calls)
        for i in range(2, len(calls)):
            self.check(1, calls[:i + 1], FAIL=calls[i][0])
        mason = self.home / '.local/share/nvim/mason/bin/stylua'
        mason.parent.mkdir(parents=True)
        (self.bin / 'stylua').rename(mason)
        self.check(0, calls)
        mason.unlink()
        (self.bin / 'zizmor').unlink()
        (self.bin / 'nixfmt').unlink()
        self.check(0, [SCAN, DIFF], 'zizmor не найден', 'stylua не найден', 'nixfmt не найден')


if __name__ == '__main__':
    unittest.main()
