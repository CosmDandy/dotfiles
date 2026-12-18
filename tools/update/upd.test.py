import json
import os
import shutil
from pathlib import Path
import pty
import re
import signal
import subprocess
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools/update/upd'
MOCK = '''#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys, time
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ['UPD_LOG'], 'a') as out:
    out.write(json.dumps([name, *args]) + '\\n')
if os.environ.get('UPD_FAIL') in (' '.join([name, *args[:2]]), ' '.join([name, *args])):
    sys.exit(int(os.environ.get('UPD_FAIL_CODE', '7')))
if os.environ.get('UPD_WAIT') == ' '.join([name, *args[:2]]):
    pathlib.Path(os.environ['UPD_LOG'] + '.waiting').touch()
    time.sleep(60)
if name == 'sudo':
    sys.exit(0 if args == ['-v'] else subprocess.call(args))
if name == 'uname':
    print(os.environ['MOCK_OS'] if args in [[], ['-s']] else os.environ.get('MOCK_ARCH', 'x86_64'))
elif name == 'whoami':
    print('tester')
elif name == 'scutil' and args == ['--get', 'LocalHostName']:
    print(os.environ.get('MOCK_LOCAL_HOST', 'macbook-cosmdandy'))
elif name == 'hostname':
    print('nixos-stand')
elif name == 'brew' and args[:1] == ['outdated']:
    print('ghostty\\nrex-app')
elif name == 'softwareupdate':
    print('No new software available.')
elif name == 'nvim' and os.environ.get('MOCK_PARSER_FAIL') and 'plugins.treesitter' in args[1]:
    sys.exit(7)
elif name == 'nvim' and '+MasonToolsUpdateSync' in args and os.environ.get('MOCK_MASON_FAIL'):
    log = pathlib.Path(os.environ['XDG_STATE_HOME']) / 'nvim/mason.log'
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open('a') as out:
        out.write('Installation failed for Package(name=test-tool) error=test\\n')
'''


class UpdateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name).resolve()
        self.bin = self.home / 'bin'
        self.bin.mkdir()
        for name in ['sudo', 'nix', 'nix-env', 'darwin-rebuild', 'nixos-rebuild', 'home-manager',
                     'brew', 'mas', 'softwareupdate', 'claude', 'npm', 'uv', 'launchctl',
                     'nvim', 'determinate-nixd', 'apt-get', 'uname', 'whoami', 'hostname', 'scutil', 'zinit']:
            p = self.bin / name
            p.write_text(MOCK)
            p.chmod(0o755)
        self.log = self.home / 'commands.jsonl'
        self.env = dict(os.environ, HOME=str(self.home), MOCK_OS='Darwin',
                        XDG_DATA_HOME=str(self.home / '.local/share'),
                        XDG_STATE_HOME=str(self.home / '.local/state'),
                        PATH=str(self.bin) + os.pathsep + os.environ['PATH'],
                        UPD_LOG=str(self.log), TERM='xterm-256color')
        (self.home / '.config/nvim').mkdir(parents=True)
        (self.home / '.config/nvim/init.lua').touch()
        zinit = self.home / '.local/share/zinit/zinit.git'
        zinit.mkdir(parents=True)
        (zinit / 'zinit.zsh').write_text('zinit() { command zinit "$@"; }\n')

    def run_upd(self, *args, system=None, terminal=False, cancel=None):
        if system:
            cmd = ['zsh', '-f', '-c',
                   'source "$1"; _upd_detect_system() { print "$MOCK_SYSTEM"; }; shift; _upd_main "$@"',
                   'test', str(SCRIPT), *args]
            self.env['MOCK_SYSTEM'] = system
        else:
            cmd = ['zsh', '-f', str(SCRIPT), *args]
        if terminal:
            result = self.run_in_pty(cmd, cancel)
        else:
            result = subprocess.run(cmd, env=self.env, capture_output=True, text=True, timeout=15)
        calls = [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []
        return result, calls

    def run_in_pty(self, cmd, cancel):
        master, slave = pty.openpty()
        try:
            with subprocess.Popen(cmd, env=self.env, stdout=subprocess.PIPE, stderr=slave,
                                  start_new_session=True, text=True) as proc:
                try:
                    if cancel:
                        marker = Path(str(self.log) + '.waiting')
                        deadline = time.monotonic() + 10
                        while not marker.exists():
                            self.assertIsNone(proc.poll())
                            self.assertLess(time.monotonic(), deadline)
                            time.sleep(.01)
                        os.killpg(proc.pid, cancel)
                    stdout, _ = proc.communicate(timeout=10)
                finally:
                    if proc.poll() is None:
                        os.killpg(proc.pid, signal.SIGKILL)
            os.set_blocking(master, False)
            chunks = []
            while True:
                try:
                    chunks.append(os.read(master, 65536))
                except BlockingIOError:
                    break
            stderr = b''.join(chunks).decode().replace('\r\n', '\n')
            return subprocess.CompletedProcess(cmd, proc.returncode, stdout, stderr)
        finally:
            os.close(slave)
            os.close(master)

    def assert_reports(self, result, *expected):
        self.assertNotIn('\x1b]7501', result.stdout)
        packets = re.findall(r'\x1b\]7501;([^\x07]*)\x07', result.stderr)
        self.assertEqual(packets, [f'id=upd:app={app}:state={state}' for app, state in expected])
        self.assertEqual(result.stderr.count('\x1b]7501'), len(expected))

    def test_install_only_applies_configuration_and_platform_retention(self):
        for system, rebuild in [('darwin', 'darwin-rebuild'), ('linux', 'home-manager'), ('nixos', 'nixos-rebuild')]:
            with self.subTest(system=system):
                self.log.unlink(missing_ok=True)
                result, calls = self.run_upd('install', system=system)
                self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
                operations = [c for c in calls if c[0] not in ['uname', 'whoami', 'hostname', 'scutil', 'sudo']]
                expected = ['nix', rebuild]
                if system == 'darwin':
                    expected += ['nix-env', 'nix-env']
                self.assertEqual([c[0] for c in operations], expected)
                self.assertIn('--no-update-lock-file', operations[0])
                self.assertIn('--no-update-lock-file', operations[1])

    def test_mini_applies_its_own_host(self):
        self.env['MOCK_LOCAL_HOST'] = 'macmini-codekvt'
        result, calls = self.run_upd('install')
        self.assertEqual(result.returncode, 0, result.stderr)
        switches = [c for c in calls if c[0] == 'darwin-rebuild']
        self.assertEqual([c[-1] for c in switches], [f'{ROOT}/nix#macmini-codekvt'])

    def test_unknown_mac_stops_before_upgrades_or_activation(self):
        for name in ['unregistered-mini', 'macmini-cosmdandy', 'MACBOOK-COSMDANDY']:
            with self.subTest(name=name):
                self.log.unlink(missing_ok=True)
                self.env['MOCK_LOCAL_HOST'] = name
                result, calls = self.run_upd()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('Unknown Mac host', result.stderr)
                self.assertEqual(calls, [['uname', '-s'], ['scutil', '--get', 'LocalHostName']])

    def test_bootstrap_mac_host_requires_an_explicit_tracked_name(self):
        selector = ROOT / 'bootstrap/macos-host.sh'
        self.env['MOCK_LOCAL_HOST'] = 'macbook-cosmdandy'
        for args, expected in [(['--host', 'macbook-cosmdandy'], 0), (['--host', 'macmini-codekvt'], 0), ([], 2),
                               (['--host', 'MACBOOK-COSMDANDY'], 1),
                               (['--host', '../darwin'], 1), (['--host', 'nixos-stand'], 1), (['--host'], 2)]:
            with self.subTest(args=args):
                result = subprocess.run([selector, *args], env=self.env, capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                if expected == 0:
                    self.assertEqual(result.stdout.strip(), args[1])

    def test_new_mac_must_be_a_tracked_regular_module(self):
        repo = self.home / 'fixture'
        hosts = repo / 'nix/hosts'
        hosts.mkdir(parents=True)
        (repo / 'bootstrap').mkdir()
        helper = repo / 'bootstrap/macos-host.sh'
        shutil.copy2(ROOT / 'bootstrap/macos-host.sh', helper)
        subprocess.run(['git', 'init', '-q', repo], check=True, env=self.env)
        module = hosts / 'second-mac.nix'
        module.write_text('{}')
        def select():
            return subprocess.run([helper, '--host', 'second-mac'], env=self.env, capture_output=True, text=True)
        self.assertNotEqual(select().returncode, 0)
        subprocess.run(['git', '-C', repo, 'add', '--', 'nix/hosts/second-mac.nix'], check=True, env=self.env)
        selected = select()
        self.assertEqual(selected.returncode, 0, selected.stderr)
        self.assertEqual(selected.stdout.strip(), 'second-mac')
        module.rename(hosts / 'other.nix')
        module.symlink_to('other.nix')
        self.assertNotEqual(select().returncode, 0)

    def test_removed_modes_are_rejected_before_any_commands(self):
        for system in ['darwin', 'linux', 'nixos']:
            for mode in ['plan', 'apply']:
                with self.subTest(system=system, mode=mode):
                    result, calls = self.run_upd(mode, system=system)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertEqual(calls, [])
                    self.assertIn('Usage: upd [install]', result.stderr)

    def test_default_runs_the_full_update(self):
        result, default = self.run_upd()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(f'upd — darwin — {ROOT}/nix#macbook-cosmdandy', result.stdout)
        self.assertIn(['brew', 'upgrade', '--formula'], default)
        self.assertIn(['brew', 'upgrade', '--cask', '--greedy', 'ghostty'], default)
        self.assertNotIn(['claude', 'update'], default)
        self.assertIn(['zinit', 'update'], default)
        self.assertTrue(any(c[0] == 'nvim' and '+MasonToolsUpdateSync' in c for c in default))
        forbidden = ['git', 'nix-collect-garbage', 'uv', 'npm']
        self.assertFalse(any(c[0] in forbidden or '--zap' in c or 'cleanup' in c for c in default))
        rebuild = next(i for i, c in enumerate(default) if c[0] == 'darwin-rebuild')
        prune = ['nix-env', '-p', '/nix/var/nix/profiles/system', '--delete-generations']
        preview = [*prune, '--dry-run', '+4']
        apply = [*prune, '+4']
        self.assertEqual(default[rebuild + 1:rebuild + 5], [
            ['sudo', *preview], preview, ['sudo', *apply], apply
        ])

    def test_failed_cask_does_not_skip_later_upgrades(self):
        self.env['UPD_FAIL'] = 'brew upgrade --cask --greedy ghostty'
        result, calls = self.run_upd()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual([c[3:] for c in calls if c[:3] == ['brew', 'upgrade', '--cask']],
                         [['--greedy', 'ghostty'], ['--greedy', 'rex-app']])
        self.assertIn('Failed casks: ghostty', result.stderr.splitlines())
        self.assertIn('Check casks: 2 outdated', result.stdout)
        self.assertIn('Upgrade rex-app (', result.stdout)
        self.assertFalse(any(c[0] == 'softwareupdate' for c in calls))

    def test_terminal_activity_transitions_once_per_stage(self):
        plain, plain_calls = self.run_upd()
        self.log.unlink()
        terminal, terminal_calls = self.run_upd(terminal=True)
        self.assertEqual(terminal.returncode, 0, terminal.stderr)
        self.assertEqual(terminal_calls, plain_calls)
        self.assertEqual(re.sub(r'\(\d+\.\d+s\)', '(time)', terminal.stdout),
                         re.sub(r'\(\d+\.\d+s\)', '(time)', plain.stdout))
        self.assertEqual(re.sub(r'\x1b\]7501;[^\x07]*\x07', '', terminal.stderr), plain.stderr)
        self.assert_reports(plain)
        self.assert_reports(terminal, *((app, 'working') for app in
                            ['nix', 'brew', 'softwareupdate', 'mas', 'nvim', 'zinit']), ('upd', 'done'))

    def test_terminal_install_has_only_nix_work(self):
        terminal, _ = self.run_upd('install', terminal=True)
        self.assertEqual(terminal.returncode, 0, terminal.stderr)
        self.assert_reports(terminal, ('nix', 'working'), ('upd', 'done'))

    def test_terminal_linux_reports_apt_and_skips_unconfigured_tools(self):
        self.env['MOCK_OS'] = 'Linux'
        (self.home / '.dotfiles-profile').write_text('private-profile\n')
        (self.home / '.config/nvim/init.lua').unlink()
        (self.home / '.local/share/zinit/zinit.git/zinit.zsh').unlink()
        terminal, _ = self.run_upd(terminal=True)
        self.assertEqual(terminal.returncode, 0, terminal.stderr)
        self.assertIn('private-profile', terminal.stdout)
        self.assert_reports(terminal, ('nix', 'working'), ('apt-get', 'working'), ('upd', 'done'))

    def test_terminal_activity_is_silent_for_dumb_terminal_help_and_usage(self):
        for args, term, code in [(('install',), 'dumb', 0), (('--help',), 'xterm', 0),
                                 (('upgrade',), 'xterm', 2)]:
            with self.subTest(args=args, term=term):
                self.env['TERM'] = term
                terminal, _ = self.run_upd(*args, terminal=True)
                self.assertEqual(terminal.returncode, code, terminal.stderr)
                self.assert_reports(terminal)

    def test_terminal_failure_finishes_once_in_the_failing_stage(self):
        for failure, args, expected in [
            ('darwin-rebuild switch --option', ('install',), [('nix', 'working'), ('nix', 'error')]),
            ('brew upgrade --formula', (), [('nix', 'working'), ('brew', 'working'), ('brew', 'error')]),
        ]:
            with self.subTest(failure=failure):
                self.env['UPD_FAIL'] = failure
                terminal, _ = self.run_upd(*args, terminal=True)
                self.assertEqual(terminal.returncode, 7, terminal.stderr)
                self.assertIn('Earlier steps remain applied', terminal.stderr)
                self.assertNotIn('Done.', terminal.stdout)
                self.assert_reports(terminal, *expected)

    def test_terminal_cancellation_clears_the_active_stage(self):
        for sig, command in [(signal.SIGINT, 'brew upgrade --formula'),
                             (signal.SIGTERM, 'brew upgrade --cask'),
                             (signal.SIGHUP, 'brew upgrade --formula')]:
            with self.subTest(sig=sig):
                self.log.unlink(missing_ok=True)
                Path(str(self.log) + '.waiting').unlink(missing_ok=True)
                self.env['UPD_WAIT'] = command
                terminal, calls = self.run_upd(terminal=True, cancel=sig)
                self.assertEqual(terminal.returncode, 128 + sig, terminal.stderr)
                self.assertNotIn('Done.', terminal.stdout)
                self.assertFalse(any(c[0] == 'softwareupdate' for c in calls))
                self.assert_reports(terminal, ('nix', 'working'), ('brew', 'working'), ('brew', 'clear'))

    def test_terminal_cancelled_child_exit_clears_without_error(self):
        self.env.update(UPD_FAIL='nix flake check', UPD_FAIL_CODE='130')
        terminal, _ = self.run_upd('install', terminal=True)
        self.assertEqual(terminal.returncode, 130, terminal.stderr)
        self.assert_reports(terminal, ('nix', 'working'), ('nix', 'clear'))

    def test_failed_darwin_activation_does_not_prune(self):
        self.env['UPD_FAIL'] = 'darwin-rebuild switch --option'
        result, calls = self.run_upd('install')
        self.assertEqual(result.returncode, 7, result.stdout + result.stderr)
        self.assertFalse(any(c[0] == 'nix-env' for c in calls))

    def test_linux_detects_profile_and_uses_apt(self):
        self.env['MOCK_OS'] = 'Linux'
        self.env['MOCK_ARCH'] = 'aarch64'
        (self.home / '.dotfiles-profile').write_text('core\n')
        result, calls = self.run_upd()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('#tester-core-aarch64-linux', result.stdout)
        self.assertIn(['apt-get', 'upgrade', '-y'], calls)
        self.assertFalse(any(c[0] == 'brew' for c in calls))

    def test_nixos_never_runs_standalone_home_manager_or_apt(self):
        result, calls = self.run_upd(system='nixos')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(any(c[0] == 'nixos-rebuild' for c in calls))
        self.assertFalse(any(c[0] in ['apt-get', 'home-manager'] for c in calls))

    def test_validation_failure_stops_before_activation(self):
        self.env['UPD_FAIL'] = 'nix flake check'
        result, calls = self.run_upd('install')
        self.assertEqual(result.returncode, 7, result.stdout + result.stderr)
        self.assertFalse(any(c[0] in ['sudo', 'darwin-rebuild', 'brew', 'claude'] for c in calls))
        self.assertIn('Earlier steps remain applied', result.stderr)

    def test_help_and_invalid_arguments_do_not_execute(self):
        for args, code in [(('--help',), 0), (('-h',), 0), (('',), 2), (('upgrade',), 2), (('install', 'extra'), 2)]:
            with self.subTest(args=args):
                result, calls = self.run_upd(*args)
                self.assertEqual(result.returncode, code)
                self.assertEqual(calls, [])
                if code == 0:
                    self.assertIn('Usage: upd [install]', result.stdout)

    def test_unsupported_system_stops(self):
        self.env['MOCK_OS'] = 'FreeBSD'
        result, calls = self.run_upd('install')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(calls, [['uname', '-s']])

    def test_home_manager_activation_is_install_only(self):
        hooks = (ROOT / 'nix/home/hooks.nix').read_text()
        self.assertLess(hooks.index('+Lazy! install'), hooks.index('TSInstallMissing'))
        self.assertNotIn('+Lazy! sync', hooks)
        self.assertNotIn('nvim-treesitter").update()', hooks)
        self.assertNotIn('installClaude', hooks)
        self.assertNotIn('tools/claude/', hooks)
        self.assertNotIn('submodule update', hooks)

    def test_homebrew_activation_uninstalls_without_zap(self):
        darwin = (ROOT / 'nix/darwin.nix').read_text()
        self.assertIn('cleanup = "uninstall";', darwin)

    def test_parser_failure_stops_update(self):
        self.env['MOCK_PARSER_FAIL'] = '1'
        result, calls = self.run_upd()
        self.assertEqual(result.returncode, 7, result.stdout + result.stderr)
        nvim = [c for c in calls if c[0] == 'nvim']
        self.assertEqual(nvim[0][2], '+Lazy! update')
        self.assertIn("require('plugins.treesitter').install(true)", nvim[1][2])
        self.assertNotIn('Done.', result.stdout)
        self.assertFalse(any(c[0] == 'zinit' for c in calls))

    def test_mason_log_failure_is_not_reported_as_success(self):
        self.env['MOCK_MASON_FAIL'] = '1'
        result, calls = self.run_upd()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('Installation failed for Package(name=test-tool)', result.stderr)
        self.assertNotIn('Done.', result.stdout)
        self.assertFalse(any(c[0] == 'zinit' for c in calls))

    def test_historical_mason_errors_do_not_fail_current_update(self):
        log = self.home / '.local/state/nvim/mason.log'
        log.parent.mkdir(parents=True)
        log.write_text('Installation failed for Package(name=old-error)\n')
        result, calls = self.run_upd()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(['zinit', 'update'], calls)

if __name__ == '__main__':
    unittest.main()
