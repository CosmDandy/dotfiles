import errno
import hashlib
import json
import os
from pathlib import Path
import re
import select
import signal
import socket
import subprocess as sp
import sys
import tempfile
import termios
import time
import unittest


LIVE = Path(__file__).resolve().parents[1]
BIN = os.environ.get('PI_TEST_BIN')
FLEET = os.environ.get('PI_TEST_SUBAGENTS')
LEFT = b'\x1b[D'


def clean(data):
    return re.sub(r'\x1b(?:\][^\x07\x1b]*(?:\x1b\\|\x07)|\[[0-?]*[ -/]*[@-~])', '', data.decode(errors='replace'))


def profile(root):
    agent = root / 'agent'
    extensions = agent / 'extensions'
    extensions.mkdir(parents=True)
    (extensions / 'provider.ts').symlink_to(LIVE / 'tests/local-provider.ts')
    (agent / 'keybindings.json').symlink_to(LIVE.parent / 'keybindings.json')
    (agent / 'settings.json').write_text(json.dumps({
        'defaultProvider': 'fixture', 'defaultModel': 'local', 'defaultTools': ['+codemode'],
        'subagents': {'defaultModel': 'fixture/local'}, 'retry': {'enabled': False},
        'fullscreenExitOutput': 'resume-hint', 'quietStartup': True, 'theme': 'light/dark',
    }))
    if FLEET:
        (agent / 'subagent-package').symlink_to(Path(FLEET).resolve())
        (agent / 'agents').symlink_to(LIVE.parent / 'agents')
        (extensions / 'work-mode.ts').symlink_to(LIVE.parent / 'extensions/work-mode.ts')
    runner = root / 'python'
    runner.write_text('#!/bin/sh\necho $$ > "$HOME/daemon"\nexec "' + sys.executable + '" "$@"\n')
    runner.chmod(0o700)
    return dict(PATH=os.environ['PATH'], HOME=str(root), TERM='xterm-256color', SHELL='/bin/bash',
                LANG='en_US.UTF-8', PI_CODING_AGENT_DIR=str(agent), PI_TEST_LIVE=str(root),
                PI_OFFLINE='1', PI_SKIP_VERSION_CHECK='1', PI_LIVE_PYTHON=str(runner), PI_LIVE_BIN=BIN,
                PI_PROGRAM_STATUS='1', PI_SUBAGENTS_TEMP_ROOT=str(root / 'jobs'))


class Client:
    def __init__(self, cwd, env, launcher):
        self.fd, slave = os.openpty()
        termios.tcsetwinsize(slave, (30, 104))
        self.process = sp.Popen([LIVE / launcher], stdin=slave, stdout=slave, stderr=slave,
                                env=env, cwd=cwd, start_new_session=True)
        os.close(slave)
        self.buffer = b''

    def read(self):
        if select.select([self.fd], [], [], .045)[0]:
            try:
                self.buffer += os.read(self.fd, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                self.process.wait(timeout=2)

    def send(self, data):
        self.buffer = b''
        os.write(self.fd, data if isinstance(data, bytes) else data.encode() + b'\r')

    def close(self):
        os.close(self.fd)
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=5)


@unittest.skipUnless(BIN, 'set PI_TEST_BIN to the regular Pi executable')
class LauncherTest(unittest.TestCase):
    def test_passthrough(self):
        with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
            root = Path(tmp).resolve()
            env = profile(root)
            version = sp.check_output([BIN, '--version'], env=env, cwd=root, timeout=10)
            for launcher in ('pi-live', 'try-live'):
                for args in (['--version'], ['-p', '--no-session', 'plain']):
                    result = sp.run([LIVE / launcher, *args], env=env, cwd=root, stdin=sp.DEVNULL,
                                    capture_output=True, check=True, timeout=15)
                    self.assertIn(version if args[0] == '--version' else b'Reply from', result.stdout)
            self.assertFalse((root / 'daemon').exists())
            self.assertFalse((root / '.local/state/pi-live').exists())


@unittest.skipUnless(BIN, 'set PI_TEST_BIN to the regular Pi executable')
class ClientCase(unittest.TestCase):
    launcher = 'pi-live'

    def profile_path(self):
        return self.env['PI_CODING_AGENT_DIR']

    def socket_key(self):
        parts = [self.profile_path().encode(), os.fsencode(os.path.realpath(self.env['PI_LIVE_BIN'])),
                 (LIVE / 'daemon.py').read_bytes()]
        return hashlib.sha256(b'\0'.join(parts)).hexdigest()[:16]

    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.env = profile(self.root)
        self.cwd = self.root / 'project'
        self.cwd.mkdir()
        key = self.socket_key()
        self.path = Path(f'/tmp/pi-live-{os.getuid()}-{key}/pi.sock')
        self.addCleanup(self.stop)
        self.client = self.launch()
        self.until("Alt+S")
        self.assertEqual(self.rows(), [])
        self.client.send(b"\r")
        self.until(lambda: self.active())
        self.a = self.active()

    def launch(self, cwd=None):
        client = Client(cwd or self.cwd, self.env, self.launcher)
        self.addCleanup(client.close)
        return client

    def stop(self):
        pid = self.root / 'daemon'
        if pid.exists() and self.path.exists():
            os.kill(int(pid.read_text()), signal.SIGTERM)
            deadline = time.monotonic() + 6
            while self.path.exists() and time.monotonic() < deadline:
                time.sleep(.05)
            self.assertFalse(self.path.exists())
        if self.path.parent.exists():
            (self.path.parent / 'pi.sock.lock').unlink(missing_ok=True)
            self.path.parent.rmdir()

    def rows(self):
        with socket.socket(socket.AF_UNIX) as sock:
            sock.settimeout(3)
            try:
                sock.connect(str(self.path))
            except (FileNotFoundError, ConnectionRefusedError):
                return []
            hello = dict(type='hello', cwd=str(self.cwd), rows=30, cols=104, env={})
            sock.sendall(json.dumps(hello).encode() + b'\n')
            with sock.makefile('rb') as stream:
                return json.loads(stream.readline())['rows']

    def active(self):
        return next((r for r in self.rows() if r['attached'] and r.get('sessionFile')), None)

    def events(self):
        path = self.root / 'events'
        return path.read_text() if path.exists() else ''

    def until(self, condition, client=None, timeout=10):
        c = client or self.client
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            c.read()
            if condition() if callable(condition) else condition in clean(c.buffer):
                return
            if c.process.poll() is not None and not callable(condition):
                break
        screen = re.sub(r' {2,}', ' ', clean(c.buffer))
        self.fail((condition, c.process.poll(), self.rows(), self.events(), screen[-1600:]))


class ToolsTest(ClientCase):
    def profile_path(self):
        agent = super().profile_path()
        server = dict(command=sys.executable, args=['-B', str(LIVE / 'tests/mcp.py')])
        (Path(agent) / 'mcp.json').write_text(json.dumps({'mcpServers': {'fixture': server}}))
        return agent

    def test_codemode_mcp(self):
        self.client.send('mcp')
        self.until('MCP fixture reply')
        self.until(lambda: 'request:toolResult:Script completed' in self.events())
        self.until(lambda: self.active()['status'] == 'done')


class LiveTest(ClientCase):
    def test_build_change(self):
        first = self.a['pid']
        (self.root / 'daemon').rename(self.root / 'old-daemon')
        next_bin = self.root / 'next-pi'
        next_bin.write_text('#!/bin/sh\necho $$ >> "$HOME/launches"\nexec "' + BIN + '" "$@"\n')
        next_bin.chmod(0o700)
        self.env['PI_LIVE_BIN'] = str(next_bin)
        previous = self.path
        self.path = Path(f'/tmp/pi-live-{os.getuid()}-{self.socket_key()}/pi.sock')
        try:
            self.client.send('old session')
            self.until('Reply from ' + str(first))
            c = self.launch()
            self.until('Alt+S', c)
            c.send(b'\x1bs')
            self.until('old session', c)
            c.send(b'\r')
            self.until('another Pi Live', c)
            self.assertEqual(self.rows(), [])
            c.send(b'\x0e')
            self.until(lambda: self.active(), c)
            self.assertNotEqual(first, self.active()['pid'])
            self.assertIn(str(self.active()['pid']), (self.root / 'launches').read_text().splitlines())
            self.client.send('old session')
            self.until('Reply from ' + str(first))
        finally:
            try:
                self.stop()
            finally:
                self.path = previous
                (self.root / 'old-daemon').replace(self.root / 'daemon')

    def test_theme(self):
        c = self.client
        c.send(b'\x1b[I')
        self.until(lambda: b'\x1b[?996n' in c.buffer)
        c.send(b'\x1b[?997;2n')
        self.until(lambda: b'\x1b]11;?' in c.buffer)
        c.send('/live-theme')
        self.until(lambda: 'theme:light' in self.events())
        c.send(LEFT)
        self.until('Ctrl+N')
        self.assertIn(b'\x1b[?996n', c.buffer)
        c.send(b'\r')
        self.until(lambda: b'\x1b[?996n' in c.buffer)
        c.send(b'\x1b[?997;1n')
        self.until(lambda: b'\x1b]11;?' in c.buffer)
        c.send('/live-theme')
        self.until(lambda: 'theme:dark' in self.events())
        self.assertEqual(self.active()['pid'], self.a['pid'])

    def test_board_title_and_remove(self):
        c = self.client
        c.send('alpha')
        self.until(lambda: self.active()['status'] == 'done')
        c.send('/name fix login')
        title = '\x1b]0;pi · fix login\x07'.encode()
        self.until(lambda: title in c.buffer)
        journal = Path(self.a['sessionFile'])
        c.send(LEFT)
        self.until('? Keys')
        self.assertIn('pi · Live sessions'.encode(), c.buffer)
        self.assertNotIn('Ctrl+X', clean(c.buffer))
        c.send(b'?')
        self.until('Ctrl+R')
        c.send(b'\x1b')
        self.until('Ctrl+N')
        c.send(b'\x12')
        self.until('Esc Cancel')
        c.send(b'\x15board name\r')
        self.until(lambda: self.rows()[0]['name'] == 'board name')
        self.assertIn('board name', journal.read_text())
        c.send(b'\r')
        self.until(lambda: '\x1b]0;pi · board name\x07'.encode() in c.buffer)
        c.send(LEFT)
        self.until('Ctrl+N')
        c.send(b'\x18')
        self.until('Remove?')
        c.send(b'y')
        self.until('New session')
        self.assertTrue(journal.is_file())
        self.assertFalse(self.rows())

    def test_unfocused_completion(self):
        c = self.client
        c.send(b'hold\r\x1b[O')
        self.until(lambda: 'request:user:hold' in self.events())
        (self.root / 'hold').touch()
        title = 'Session ' + self.a['id']
        self.until(lambda: ('\x1b]0;pi · ◉ 1 · ' + title + '\x07').encode() in c.buffer)
        self.assertTrue(self.active()['unread'])
        self.until('◉ 1')
        c.send(b'\x1b[I')
        self.until(lambda: ('\x1b]0;pi · ' + title + '\x07').encode() in c.buffer)
        self.assertFalse(self.active()['unread'])

    def test_switch(self):
        c = self.client
        c.send('alpha')
        self.until(lambda: self.active()['status'] == 'done')
        c.send('/ask-live')
        self.until(lambda: 'waiting' in self.events())
        c.send(LEFT)
        self.until('Ctrl+N')
        self.until('alpha')
        self.assertNotIn('Reply from', clean(c.buffer))
        self.assertFalse(self.active())
        c.send(b'\x0e')
        self.until(lambda: self.active() and len(self.rows()) == 2)
        b = self.active()
        c.send('beta')
        self.until(lambda: self.active()['status'] == 'done')
        (self.root / 'ask').touch()
        self.until(lambda: any(r['status'] == 'blocked' for r in self.rows()) and b'id=live-' in c.buffer)
        self.assertEqual(self.active()['pid'], b['pid'])
        self.until('Live · Needs input · Session ' + self.a['id'])
        c.send(LEFT)
        self.until('Ctrl+N')
        c.send(b'alpha')
        self.until('Needs input')
        self.assertNotIn('Live question', clean(c.buffer))
        self.assertFalse(self.active())
        c.send(b'\r')
        self.until('Live question')
        c.send(b'ac' + LEFT + b'b\r')
        self.until(lambda: str(self.a['pid']) + ' answer:abc' in self.events())
        c.send('!echo once >> once; while [ ! -e go ]; do sleep .1; done; echo completed > result')
        self.until(lambda: (self.cwd / 'once').exists())
        c.send(b'\x04')
        self.until(lambda: c.process.poll() is not None)
        self.assertEqual(c.process.returncode, 0)
        (self.cwd / 'go').touch()
        self.client = c = self.launch()
        self.until('Ctrl+N')
        self.assertEqual(len(self.rows()), 2)
        self.assertTrue((self.cwd / 'result').exists())
        termios.tcsetwinsize(c.fd, (38, 84))
        c.process.send_signal(signal.SIGWINCH)
        c.send(b'alpha\r')
        self.until('Reply from')
        self.assertEqual(self.active()['pid'], self.a['pid'])
        self.assertEqual(self.active()['sessionFile'], self.a['sessionFile'])
        self.assertEqual((self.cwd / 'once').read_text(), 'once\n')
        messages = [json.loads(line).get('message', {}) for line in Path(self.a['sessionFile']).read_text().splitlines()]
        self.assertEqual([m['role'] for m in messages if m.get('role') == 'user'], ['user'])
        c.send(b'draft' + LEFT + b'X')
        self.until('drafX')
        self.assertEqual(self.active()['pid'], self.a['pid'])

    def test_projects(self):
        c = self.client
        c.send('outsideproject')
        self.until(lambda: self.active()['status'] == 'done')
        c.send(b'\x04')
        self.until(lambda: c.process.poll() is not None)
        repo = self.root / 'repo'
        repo.mkdir()
        def git(*args):
            sp.run(['git', *args], cwd=repo, env=self.env, check=True, stdout=sp.DEVNULL)
        git('init', '-q', '-b', 'main')
        (repo / 'shared').write_text('base')
        git('add', 'shared')
        git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init')
        self.client = c = self.launch(repo)
        self.until("Alt+S")
        c.send(b"\x0e")
        self.until(lambda: len(self.rows()) == 2 and self.active())
        self.assertEqual(self.active()['cwd'], str(repo))
        c.send('repoproject')
        self.until(lambda: self.active()['status'] == 'done')
        c.send(LEFT)
        self.until('Ctrl+N')
        self.assertNotIn('outsideproject', clean(c.buffer))
        c.send(b'\t')
        self.until('outsideproject')
        c.send(b'\t')
        self.until('Tab All projects')
        (repo / 'shared').write_text('uncommitted')
        c.send(b'\x14')
        self.until(lambda: len(self.rows()) == 3 and self.active())
        other = Path(self.active()['cwd'])
        self.assertNotEqual(other, repo)
        self.assertEqual((other / 'shared').read_text(), 'base')
        other_client = self.launch(other)
        self.until('repoproject', other_client)
        self.assertEqual(len(self.rows()), 3)
        c.send('worktreetask')
        self.until(lambda: self.active()['status'] == 'done')
        file = self.active()['sessionFile']
        c.send(LEFT)
        self.until('Alt+S')
        c.send(b'\x18y')
        self.until(lambda: len(self.rows()) == 2)
        c.send(b'worktreetask')
        self.until('Saved')
        c.send(b'\r')
        self.until('Reply from')
        self.assertEqual(self.active()['sessionFile'], file)
        self.assertEqual(self.active()['cwd'], str(other))

    def test_takeover(self):
        self.client.send(b'original')
        self.until('original')
        other = self.launch()
        self.until('Ctrl+N', other)
        self.assertEqual(len(self.rows()), 1)
        other.send(b'\r')
        self.until('Take over?', other)
        other.send(b'n')
        self.until('Ctrl+N', other)
        self.client.send(b'writer')
        self.until('writer')
        other.send(b'\r')
        self.until('Take over?', other)
        other.send(b'y')
        def transferred():
            other.read()
            return 'Control transferred' in clean(self.client.buffer) and 'originalwriter' in clean(other.buffer)
        self.until(transferred)
        self.client.send(b'wrong\r')
        other.send(b'\r')
        self.until(lambda: 'request:user:originalwriter' in self.events(), other)
        self.assertNotIn('wrong', self.events())

    def test_history(self):
        c = self.client
        c.send('firstmessage')
        self.until(lambda: self.active()['status'] == 'done')
        c.send('/new')
        self.until(lambda: len(self.rows()) == 2 and self.active())
        b = self.active()
        c.send('secondmessage')
        self.until(lambda: self.active()['status'] == 'done')
        c.send('/resume')
        self.until('firstmessage')
        c.send(b'firstmessage\x04')
        self.until('Live session:')
        c.send(b'\r')
        self.until(lambda: self.active() and self.active()['pid'] == self.a['pid'])
        self.assertEqual(len(self.rows()), 2)
        self.until('Reply from')
        c.send('/quit')
        self.until(lambda: len(self.rows()) == 1)
        c.send(b'\r')
        self.until('Reply from')
        self.assertEqual(self.active()['pid'], b['pid'])
        c.send(b'\x1bs')
        self.until('firstmessage')
        c.send(b'firstmessage\r')
        self.until(lambda: self.active() and self.active()['sessionFile'] == self.a['sessionFile'])
        self.assertNotEqual(self.active()['pid'], self.a['pid'])
        self.until('Reply from')
        c.send(b'\x1b')
        self.until('NORMAL')
        c.send(b' sn')
        self.until(lambda: len(self.rows()) == 3 and self.active())
        self.assertEqual(len({r['pid'] for r in self.rows()}), 3)

    def test_board_resume(self):
        c = self.client
        c.send('boardhistory')
        self.until(lambda: self.active()['status'] == 'done')
        c.send(LEFT)
        self.until('Alt+S')
        c.send(b'boardhi\x1bs')
        self.until('No saved sessions')
        c.send(b'\x1b')
        self.until('/ boardhi')
        c.send(b'\r')
        self.until(lambda: self.active() and self.active()['pid'] == self.a['pid'])
        self.until('Reply from')
        c.send(LEFT)
        self.until('Alt+S')
        c.send(b'\x18y')
        self.until(lambda: not self.rows())
        self.until('Recent')
        c.send(b'\x1bs')
        self.until('/ History')
        c.send(b'\x18')
        self.until('History is read-only')
        self.assertTrue(Path(self.a['sessionFile']).is_file())
        c.send(b'\r')
        self.until('Reply from')
        self.assertEqual([r['sessionFile'] for r in self.rows()], [self.a['sessionFile']])
        self.assertNotEqual(self.active()['pid'], self.a['pid'])

    def test_saved_search_across_projects(self):
        c = self.client
        c.send('archivedtask')
        self.until(lambda: self.active()['status'] == 'done')
        c.send('/quit')
        self.until(lambda: c.process.poll() is not None)
        other = self.root / 'other'
        other.mkdir()
        self.client = c = self.launch(other)
        self.until('New session')
        c.send(b'archivedtask')
        self.until('No matches')
        c.send(b'\t')
        self.until('Saved')
        self.assertEqual(self.rows(), [])
        c.send(b'\r')
        self.until('Reply from')
        self.assertEqual([r['sessionFile'] for r in self.rows()], [self.a['sessionFile']])
        self.assertEqual(self.active()['cwd'], str(self.cwd))

    def test_first_session_handoff(self):
        c = self.client
        os.write(c.fd, b'hello\r')
        self.until('Reply from')
        startup, handoff, worker = c.buffer.partition(b'\x1b[?1049l')
        self.assertTrue(handoff)
        self.assertEqual(clean(startup).strip(), '')
        self.assertIn('Reply from', clean(worker))

    def test_keyboard_after_reattach(self):
        c = self.client
        c.send('keyboard')
        self.until('Reply from')
        c.send(b'\x04')
        self.until(lambda: c.process.poll() is not None)
        self.client = c = self.launch()
        self.until('Ctrl+N')
        output = c.buffer
        c.send(b'\r')
        self.until(lambda: self.active() and b'\x1b[?1049h' in c.buffer)
        self.until('Reply from')
        output += c.buffer
        c.send(b'\x1b[100;5u')
        self.until(lambda: b'\x1b[?1049l' in c.buffer)
        os.write(c.fd, b'\x1b[100;5:3u')
        self.until(lambda: c.process.poll() is not None)
        self.assertNotIn(b'[100;5:3u', c.buffer)
        self.assertEqual(c.process.returncode, 0)
        self.assertEqual(self.rows()[0]['pid'], self.a['pid'])
        self.assertFalse(self.active())
        primary, alternate = [0], [0]
        screen = primary
        for command in re.findall(rb'\x1b\[(\?1049[hl]|[>=<]\d*u)', output + c.buffer):
            if command == b'?1049h':
                screen = alternate
            elif command == b'?1049l':
                screen = primary
            elif command.startswith(b'>'):
                screen.append(int(command[1:-1]))
            elif command.startswith(b'='):
                screen[-1] = int(command[1:-1])
            elif len(screen) > 1:
                screen.pop()
        self.assertIs(screen, primary)
        self.assertEqual(primary, [0])
        self.assertEqual(alternate, [0])

    def test_suspend_and_import(self):
        c = self.client
        c.send('fromoutside')
        self.until(lambda: self.active()['status'] == 'done')
        external = self.root / 'imported.jsonl'
        external.write_bytes(Path(self.a['sessionFile']).read_bytes())
        c.send(b'\x1a')
        self.until(lambda: c.process.poll() is not None, timeout=4)
        self.assertFalse(self.active())
        self.client = c = self.launch()
        self.until('Ctrl+N')
        c.send(b'\r')
        self.until('Reply from')
        self.assertEqual(self.active()['pid'], self.a['pid'])
        c.send('/import ' + str(external))
        self.until('Import session')
        c.send(b'\r')
        self.until(lambda: self.active() and self.active()['sessionFile'].endswith('/imported.jsonl'))
        self.until('Session imported from:')
        c.send(LEFT)
        self.until('Ctrl+N')
        board = clean(c.buffer.split('pi · Live sessions'.encode())[-1])
        self.assertIn('fromoutside', board)
        self.assertNotIn('Reply from', board)

    def test_reload_and_fork(self):
        c = self.client
        c.send('beforefork')
        self.until(lambda: self.active()['status'] == 'done')
        c.send('/reload')
        self.until('Reloaded keybindings')
        c.send(LEFT)
        self.until('Ctrl+N')
        c.send(b'\x1b')
        self.until(lambda: self.active() and b'\x1b[?1049h' in c.buffer)
        self.until('Reply from')
        c.send('forkpoint')
        self.until(lambda: 'request:user:forkpoint' in self.events() and self.active()['status'] == 'done')
        c.send('/fork')
        self.until('beforefork')
        c.send(b'\r')
        self.until(lambda: self.active() and self.active().get('parentSession') == self.a['sessionFile'])
        child = self.active()
        self.assertNotEqual(child['pid'], self.a['pid'])
        self.until(lambda: 'forkpoint' in clean(c.buffer.split(b'\x1b[?1049h')[-1]))
        self.assertEqual(self.events().count('request:user:forkpoint'), 1)
        self.until('Reply from ' + str(self.a['pid']))
        c.send(b'-edited\r')
        self.until(lambda: f"{child['pid']} request:user:forkpoint-edited" in self.events())
        self.until(lambda: self.active()['status'] == 'done')
        self.assertEqual(self.prompts(child), ['beforefork', 'forkpoint-edited'])
        self.assertEqual(self.prompts(self.a), ['beforefork', 'forkpoint'])
        c.send(LEFT)
        self.until('↳ beforefork')
        self.assertEqual(len(self.rows()), 2)

    def prompts(self, row):
        entries = [json.loads(line) for line in Path(row['sessionFile']).read_text().splitlines()]
        return [''.join(part['text'] for part in e['message']['content'] if part['type'] == 'text')
                for e in entries if e.get('message', {}).get('role') == 'user']

    def test_fork_while_working(self):
        c = self.client
        c.send('hold')
        self.until(lambda: 'request:user:hold' in self.events())
        c.send('/fork')
        self.until('hold')
        c.send(b'\r')
        self.until(lambda: self.active() and self.active().get('parentSession') == self.a['sessionFile'])
        child = self.active()
        self.assertNotEqual(child['pid'], self.a['pid'])
        self.until(lambda: 'hold' in clean(c.buffer.split(b'\x1b[?1049h')[-1]))
        self.assertEqual(self.prompts(child), [])
        self.assertEqual(child['parentSession'], self.a['sessionFile'])
        parent = next(r for r in self.rows() if r['id'] == self.a['id'])
        self.assertEqual((parent['pid'], parent['status'], parent['attached']), (self.a['pid'], 'working', False))
        c.send(b'\x15independent\r')
        self.until('Reply from ' + str(child['pid']))
        self.assertEqual(self.events().count('request:user:hold'), 1)
        (self.root / 'hold').touch()
        self.until(lambda: all(r['status'] == 'done' for r in self.rows()))
        self.until('Live · Done · Session ' + parent['id'])
        self.assertIn(f"id=live-{parent['id']}:state=done:app=pi".encode(), c.buffer)
        self.until(lambda: ('pi · ◉ 1 · Session ' + child['id']).encode() in c.buffer)
        c.send(LEFT)
        self.until('↳ hold')
        self.assertIn('pi · ◉ 1 · Live sessions'.encode(), c.buffer)
        c.send(b'\x1b[A')
        self.until('› hold')
        self.assertTrue(next(r['unread'] for r in self.rows() if r['id'] == parent['id']))
        c.send(b'\r')
        self.until('Reply from ' + str(parent['pid']))
        self.until(lambda: ('\x1b]0;pi · Session ' + parent['id'] + '\x07').encode() in c.buffer)
        self.assertFalse(any(r['unread'] for r in self.rows()))
        c.send('/quit')
        self.until(lambda: len(self.rows()) == 1)
        self.until('Ctrl+N')
        c.send(b'\r')
        self.until('Reply from ' + str(child['pid']))
        self.assertEqual(self.active()['pid'], child['pid'])
        c.send('still here')
        self.until(lambda: 'request:user:still here' in self.events())
        self.assertEqual(self.prompts(child), ['independent', 'still here'])

    def assert_terminal_exit(self):
        c = self.client
        self.until(lambda: c.process.poll() is not None, timeout=5)
        self.assertEqual(c.process.returncode, 0)
        self.assertNotIn('Live sessions', clean(c.buffer))
        self.assertNotIn('No live sessions', clean(c.buffer))

    def test_interrupt_and_double_ctrl_c(self):
        c = self.client
        c.send('hold')
        self.until(lambda: 'request:user:hold' in self.events())
        c.send(b'\x03')
        self.until(lambda: self.active() and self.active()['status'] == 'idle')
        self.assertEqual(self.active()['pid'], self.a['pid'])
        c.send('after interrupt')
        self.until('Reply from')
        c.send(b'\x03\x03')
        self.assert_terminal_exit()
        self.assertEqual(self.rows(), [])

    def test_double_ctrl_c_preserves_other_session(self):
        c = self.client
        c.send('hold')
        self.until(lambda: 'request:user:hold' in self.events())
        c.send(LEFT)
        self.until('Ctrl+N')
        c.send(b'\x0e')
        self.until(lambda: self.active() and self.active()['pid'] != self.a['pid'])
        c.send(b'\x1b[99;5u\x1b[99;5:3u' * 2)
        self.assert_terminal_exit()
        self.assertEqual([(r['pid'], r['status']) for r in self.rows()], [(self.a['pid'], 'working')])
        self.client = c = self.launch()
        self.until('Ctrl+N')
        c.send(b'\x03')
        self.assert_terminal_exit()
        self.assertEqual(self.rows()[0]['pid'], self.a['pid'])
        (self.root / 'hold').touch()
        self.until(lambda: self.rows()[0]['status'] == 'done')

    def test_quit_shows_remaining_project(self):
        c = self.client
        c.send('other project')
        self.until('Reply from')
        c.send(b'\x04')
        self.until(lambda: c.process.poll() is not None)
        other = self.root / 'other'
        other.mkdir()
        self.client = c = self.launch(other)
        self.until("Alt+S")
        c.send(b"\x0e")
        self.until(lambda: self.active() and self.active()['cwd'] == str(other))
        c.send('/quit')
        self.until('All projects')
        self.until('other project')
        self.assertEqual([r['pid'] for r in self.rows()], [self.a['pid']])
        c.send(b'\r')
        self.until(lambda: self.active() and self.active()['pid'] == self.a['pid'])

    def test_quit(self):
        c = self.client
        c.send('hold')
        self.until(lambda: 'request:user:hold' in self.events())
        c.send('/quit')
        self.until('Quit live session?')
        c.send(b'\x1b')
        self.until(lambda: self.active()['status'] == 'working')
        c.send('/quit')
        self.until('Quit live session?')
        c.send(b'\r')
        self.assert_terminal_exit()
        self.assertEqual(self.rows(), [])


@unittest.skipUnless(FLEET and BIN, 'set PI_TEST_BIN and PI_TEST_SUBAGENTS to the managed packages')
class TrialTest(ClientCase):
    launcher = 'try-live'

    def profile_path(self):
        work_mode = Path(super().profile_path()) / 'extensions/work-mode.ts'
        work_mode.unlink()
        work_mode.write_text('export default function() { throw new Error("Wrong profile"); }')
        return str(self.root / '.local/state/pi-live/agent')

    def test_fleet(self):
        self.client.send('delegate')
        self.until(lambda: self.active()['agents'] == 1, timeout=18)
        self.until(lambda: self.active()['waiting'] == 1, timeout=15)
        self.assertEqual(self.active()['status'], 'blocked')
        self.client.send('/quit')
        self.until('Quit live session?')
        self.client.send(b'\x1b')
        self.until('1 active agent')
        self.client.send('/agents')
        self.until('fleet inspector')
        self.until('basic')
        self.client.send(b'q')
        self.until('1 active agent')
        self.client.send(LEFT)
        self.until('Ctrl+N')
        self.until('Needs input')
        self.client.send(b'\x0e')
        self.until(lambda: len(self.rows()) == 2 and self.active())
        self.client.send('other')
        self.until(lambda: self.active()['status'] == 'done')
        self.assertEqual(self.active()['agents'], 0)
        self.client.send(LEFT)
        self.until('Needs input')
        self.client.send(b'\x1b[A\r')
        self.until(lambda: self.active() and self.active()['pid'] == self.a['pid'])
        self.until('1 active agent')
        self.client.send('respond')
        self.until(lambda: self.active()['waiting'] == 0)
        (self.root / 'child').touch()
        self.until(lambda: self.active()['agents'] == 0, timeout=18)
