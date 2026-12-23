import base64
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import termios
import time
import tty
import unittest
from unittest.mock import Mock, patch


DAEMON = Path(__file__).resolve().parents[1] / 'daemon.py'


def line(**msg):
    return json.dumps(msg).encode() + b'\n'


def fake_worker():
    env = os.environ
    assert sys.argv[1:3] == ['-e', env['EXPECTED_WORKER']]
    assert env['TERM'] == 'xterm-256color' and env['PI_PROGRAM_STATUS'] == '1'
    assert os.tcgetpgrp(0) == os.getpgrp() == os.getpid()
    tty.setraw(0)
    sock = socket.socket(socket.AF_UNIX)
    sock.connect(env['PI_LIVE_SOCKET'])
    sock.sendall(line(type='worker', id=env['PI_LIVE_ID'], token=env['PI_LIVE_TOKEN']))
    stream = sock.makefile('rb')
    first = json.loads(stream.readline())
    if first['type'] == 'unread':
        first = json.loads(stream.readline())
    assert first == {'type': 'redraw'}
    name = env['ORIGIN']
    fields = dict(type='status', name=name, status='idle', waiting=0, agents=0)
    if len(sys.argv) > 3:
        assert sys.argv[3] == '--session'
        fields['sessionFile'] = sys.argv[4]
    sock.sendall(line(**fields))
    while True:
        command = os.read(0, 65536)
        if command == b'quit':
            return
        if command == b'size':
            print(termios.tcgetwinsize(0), flush=True)
        elif command == b'redraw':
            while (reply := json.loads(stream.readline()))['type'] == 'journals':
                pass
            print(reply['type'], flush=True)
        elif command.startswith(b'{'):
            msg = json.loads(command)
            if msg['type'] == 'status':
                if msg.pop('background', False):
                    sock.sendall(line(type='picker'))
                fields['answered'] = False
                fields.update(msg)
                msg = fields
            sock.sendall(line(**msg))
        elif command == b'flood':
            for _ in range(512):
                os.write(1, b'X' * 16384)
        else:
            os.write(1, command)


class Client:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(4)
        self.sock.connect(str(path))
        self.stream = self.sock.makefile('rb')

    def close(self):
        self.stream.close()
        self.sock.close()

    def send(self, kind, **fields):
        data = line(type=kind, **fields)
        self.sock.sendall(data[:3])
        self.sock.sendall(data[3:])

    def receive(self, kind, condition=lambda m: True):
        while True:
            data = self.stream.readline()
            if not data:
                raise EOFError(kind)
            msg = json.loads(data)
            if msg['type'] == 'attached':
                self.attachment = dict(id=msg['id'], generation=msg['generation'])
            if msg['type'] == 'error' and kind != 'error':
                raise AssertionError(msg)
            if (kind is None or msg['type'] == kind) and condition(msg):
                return msg

    def row(self, sid, **values):
        def match(row):
            return row['id'] == sid and all(row.get(k) == v for k, v in values.items())
        listing = self.receive('list', lambda m: any(map(match, m['rows'])))
        return next(filter(match, listing['rows']))

    def input(self, value):
        data = line(**value) if isinstance(value, dict) else value
        self.send('input', data=base64.b64encode(data).decode(), **self.attachment)

    def output(self, expected):
        data = b''
        while len(data) < len(expected):
            data += base64.b64decode(self.receive('output')['data'])
        if data != expected:
            raise AssertionError((expected, data[:100]))

    def new(self, **fields):
        self.send('new', **fields)
        sid = self.receive('attached')['id']
        row = self.row(sid, attached=True, name=self.origin)
        return row


class DaemonTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.path = self.root / 'private' / 'live'
        self.worker = self.root / 'fake'
        self.worker.write_bytes(f'#!{sys.executable}\n'.encode() + Path(__file__).read_bytes())
        self.worker.chmod(0o700)
        self.env = dict(PATH=os.environ['PATH'], HOME=str(self.root), PI_LIVE_BIN=str(self.worker),
                        PI_LIVE_WORKER=str(self.root / 'worker.ts'), ORIGIN='daemon')
        self.proc = self.start(self.path)
        self.addCleanup(self.stop)
        deadline = time.monotonic() + 5
        while self.proc.poll() is None and time.monotonic() < deadline:
            with socket.socket(socket.AF_UNIX) as probe:
                if probe.connect_ex(str(self.path)) == 0:
                    return
            time.sleep(.01)
        self.fail('daemon failed to start')

    def start(self, path):
        return subprocess.Popen([sys.executable, DAEMON, path], env=self.env, cwd='/', stderr=subprocess.PIPE)

    def stop(self):
        self.proc.terminate()
        _, errors = self.proc.communicate(timeout=6)
        self.assertEqual((self.proc.returncode, errors), (0, b''))
        self.assertFalse(self.path.exists())

    def connect(self):
        client = Client(self.path)
        self.addCleanup(client.close)
        return client

    def client(self, cwd=None, origin='client'):
        client = self.connect()
        client.send('hello', cwd=str(cwd or self.root), rows=30, cols=80,
                    env=dict(ORIGIN=origin, EXPECTED_WORKER=self.env['PI_LIVE_WORKER']))
        client.origin = origin
        client.initial = client.receive('list')
        return client

    def test_rename_only_detached(self):
        a, b = self.client(), self.client()
        row = a.new()
        b.send('rename', id=row['id'], name='test')
        self.assertIn('another terminal', b.receive('error')['message'])
        a.input(b'size')
        a.output(b'(30, 80)\n')
        b.send('attach', id=row['id'])
        self.assertEqual(b.receive('confirm')['id'], row['id'])
        a.send('detach')
        b.row(row['id'], attached=False)
        for name in ('   ', '\x07', 'a' * 81):
            b.send('rename', id=row['id'], name=name)
            self.assertIn('1–80', b.receive('error')['message'])

    def test_disconnect_takeover_resize_and_exit(self):
        a, b = self.client(), self.client()
        row = a.new()
        sid = row['id']
        self.assertEqual(row['name'], 'client')
        b.send('attach', id=sid)
        self.assertEqual(b.receive('confirm')['id'], sid)
        a.input(b'size')
        a.output(b'(30, 80)\n')
        b.send('resize', rows=50, cols=140)
        b.send('attach', id=sid, force=True)
        self.assertEqual(a.receive('detached')['reason'], 'taken')
        b.receive('attached')
        a.input(b'quit')
        b.input(b'redraw')
        b.output(b'redraw\n')
        b.input(b'size')
        b.output(b'(50, 140)\n')
        b.send('resize', rows=45, cols=90)
        b.input(b'size')
        b.output(b'(45, 90)\n')
        b.close()
        self.assertEqual(a.row(sid, attached=False)['pid'], row['pid'])
        a.send('attach', id=sid)
        a.receive('attached')
        a.input(b'\x00\xff\x03')
        a.output(b'\x00\xff\x03')
        a.input(dict(type='exit'))
        self.assertEqual(a.receive('detached')['reason'], 'exit')
        a.send('attach', id=sid)
        a.receive('attached')
        a.input(b'quit')
        self.assertEqual(a.receive('detached')['reason'], 'exit')
        a.receive('list', lambda m: not m['rows'])

    def test_history_and_worker_actions(self):
        cwd = self.root / 'history'
        cwd.mkdir()
        file = cwd / 'saved.jsonl'
        contents = line(type='session', cwd=str(cwd), id='fixture')
        file.write_bytes(contents)
        alias = self.root / 'alias.jsonl'
        alias.symlink_to(file)
        a, b = self.client(), self.client(origin='other')
        original = a.new(sessionFile=str(alias))
        self.assertEqual((original['cwd'], original['sessionFile']), (str(cwd), str(file)))
        sid = original['id']
        a.input(dict(type='picker'))
        self.assertEqual(a.receive('detached')['reason'], 'picker')
        b.send('new', sessionFile=str(file))
        self.assertEqual(b.receive('attached')['id'], sid)
        previous = b.attachment
        b.input(dict(type='new'))
        second = b.receive('attached')['id']
        self.assertNotEqual(second, sid)
        b.row(second, name='client', cwd=str(cwd))
        b.input(dict(type='status', sessionFile=str(cwd / 'fork.jsonl'), parentSession=str(alias)))
        branch = b.row(second, parentSession=str(file))
        self.assertEqual(branch['parentSession'], original['sessionFile'])
        b.send('input', **previous, data='cXVpdA==')
        b.send('input', id=second, generation=previous['generation'], data='cXVpdA==')
        b.input(b'owner')
        b.output(b'owner')
        a.send('attach', id=sid)
        a.receive('attached')
        b.input(dict(type='new', sessionFile=str(alias)))
        b.receive('detached')
        self.assertEqual(b.receive('confirm')['id'], sid)
        b.send('attach', id=second)
        b.receive('attached')
        b.input(dict(type='new', sessionFile=str(self.root / 'missing.jsonl')))
        b.receive('detached')
        b.receive('error')
        b.row(second, attached=False)
        self.assertEqual(file.read_bytes(), contents)
        a.input(b'quit')
        a.receive('detached')
        reopened = a.new(sessionFile=str(alias))
        self.assertNotEqual(reopened['pid'], original['pid'])
        self.assertEqual(file.read_bytes(), contents)

    def test_simultaneous_resume(self):
        file = self.root / 'saved.jsonl'
        file.write_bytes(line(type='session', cwd=str(self.root), id='fixture'))
        a, b = self.client(), self.client()
        for client in (a, b):
            client.send('new', sessionFile=str(file))
        replies = [client.receive(None, lambda m: m['type'] in ('attached', 'confirm')) for client in (a, b)]
        self.assertEqual({m['type'] for m in replies}, {'attached', 'confirm'})
        self.assertEqual(replies[0]['id'], replies[1]['id'])
        self.assertEqual(len(self.client().initial['rows']), 1)

    def test_git_and_outside(self):
        repo = self.root / 'repo'
        repo.mkdir()
        def git(*args, data=None):
            return subprocess.check_output(['git', *args], cwd=repo, input=data, env=self.env)
        git('init', '-q', '-b', 'main')
        git('fast-import', '--quiet', data=b'commit refs/heads/main\ncommitter Fixture <fixture@example.org> 1000000000 +0000\ndata 4\ntest\nM 100644 inline sample\ndata 3\nabc\ndone\n')
        git('reset', '--hard', 'HEAD')
        sub = repo / 'sub'
        sub.mkdir()
        a = self.client(sub)
        self.assertEqual(a.initial['project'], str(repo))
        self.assertEqual(a.new()['cwd'], str(sub))
        row = a.new(worktree=True)
        other = Path(row['cwd'])
        self.assertEqual(other.parent, repo.parent)
        self.assertNotEqual(row['branch'], 'main')
        (other / 'sample').write_text('changed')
        self.assertEqual((repo / 'sample').read_text(), 'abc')
        b = self.client(other)
        self.assertEqual(b.initial['project'], str(repo))
        self.assertEqual(b.new()['project'], str(repo))
        outside = self.client()
        self.assertEqual(outside.initial['project'], str(self.root))
        self.assertEqual(len(outside.initial['rows']), 3)
        outside.send('new', worktree=True)
        outside.receive('error')

    def test_status_pin_auth_and_notices(self):
        a, b = self.client(), self.client()
        sid = a.new()['id']
        impostor = self.connect()
        impostor.send('worker', id=sid, token='bad')
        self.assertFalse(impostor.stream.readline())
        a.input(dict(type='status', agents=2, waiting=1, background=True))
        b.row(sid, status='blocked', agents=2, waiting=1)
        notice = b.receive('notice')
        self.assertEqual((notice['status'], notice['name']), ('blocked', f'Session {sid}'))
        b.send('pin', id=sid)
        b.row(sid, pinned=True)
        a.send('attach', id=sid)
        a.receive('attached')
        a.input(dict(type='status', waiting=0))
        b.row(sid, status='working')
        a.input(dict(type='status', status='done', agents=0, background=True, title='fix login', answered=True))
        done = b.row(sid, status='done', unread=True)
        notice = b.receive('notice')
        self.assertEqual((notice['status'], notice['name']), ('done', 'fix login'))
        b.send('pin', id=sid)
        pinned = b.row(sid, pinned=False, unread=True)
        self.assertEqual(pinned['updated'], done['updated'])
        a.send('attach', id=sid)
        a.receive('attached')
        a.input(dict(type='status', status='error', background=True))
        self.assertEqual(b.receive('notice')['status'], 'error')
        self.assertEqual(a.receive('list', lambda m: m['rows'][0]['status'] == 'error')['rows'][0]['id'], sid)

    def test_unread_counts_sessions_until_opened_or_focused(self):
        a, b = self.client(), self.client()
        first = a.new()['id']
        a.input(dict(type='status', status='done', answered=True))
        b.row(first, status='done', unread=False)
        a.send('focus', **a.attachment, focused=False)
        a.input(dict(type='status', status='working'))
        started = b.row(first, status='working')
        a.input(dict(type='status', status='blocked'))
        self.assertEqual(b.row(first, status='blocked')['updated'], started['updated'])
        a.input(dict(type='status', status='done', answered=True))
        b.row(first, unread=True)
        a.send('focus', generation=a.attachment['generation'] - 1, focused=True)
        a.input(dict(type='status', status='working'))
        b.row(first, status='working', unread=True)
        a.input(dict(type='status', status='done', answered=True))
        b.row(first, status='done', unread=True)
        self.assertEqual(self.client().initial['unread'], 1)
        second = b.new()['id']
        b.input(dict(type='status', status='done', answered=True, background=True))
        listing = a.receive('list', lambda m: m['unread'] == 2)
        self.assertTrue(all(row['unread'] for row in listing['rows']))
        a.send('focus', **a.attachment, focused=True)
        self.assertEqual(a.receive('list')['unread'], 1)
        a.send('attach', id=second)
        a.receive('attached')
        self.assertEqual(a.receive('list')['unread'], 0)
        a.input(dict(type='status', status='working'))
        b.row(second, status='working')
        a.input(dict(type='status', status='done', background=True))
        b.row(second, attached=False, status='done', unread=False)

    def test_close_only_detached(self):
        a, b = self.client(), self.client()
        sid = a.new()['id']
        b.send('close', id=sid)
        self.assertIn('another terminal', b.receive('error')['message'])
        a.send('detach')
        b.row(sid, attached=False)
        b.send('close', id=sid)
        b.receive('list', lambda m: not m['rows'])

    def test_idle_survives_three_days_until_shutdown(self):
        sys.path.insert(0, str(DAEMON.parent))
        self.addCleanup(sys.path.pop, 0)
        import daemon
        s = daemon.Session.__new__(daemon.Session)
        s.row = dict(status='idle', waiting=0, agents=0, pinned=False, unread=False)
        server = daemon.Server(str(self.path))
        server.sessions['test'] = s
        s.proc = Mock(pid=999, **{'poll.return_value': None})
        s.owner = s.stopping = None
        s.kill = Mock()
        with patch.object(daemon.time, 'monotonic', side_effect=[259205, 259206, 259208]):
            server.tick()
            s.kill.assert_not_called()
            server.tick(shutdown=True)
            s.kill.assert_called_once_with(daemon.signal.SIGTERM)
            server.tick()
            s.kill.assert_called_with(daemon.signal.SIGKILL)

    def test_empty_daemon_exits(self):
        a = self.client()
        a.new()
        a.input(b'quit')
        a.receive('list', lambda m: not m['rows'])
        a.close()
        self.assertEqual(self.proc.wait(timeout=6), 0)
        self.assertFalse(self.path.exists())

    def test_slow_reader_and_shutdown(self):
        a, b = self.client(), self.client()
        row = a.new()
        a.input(b'flood')
        b.row(row['id'], attached=False)
        b.send('attach', id=row['id'])
        b.receive('attached')
        self.proc.terminate()
        self.proc.wait(timeout=6)
        with self.assertRaises(ProcessLookupError):
            os.kill(row['pid'], 0)

    def test_socket_lock_and_safety(self):
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        duplicates = [self.start(self.path) for _ in range(3)]
        for duplicate in duplicates:
            self.assertEqual(duplicate.communicate(timeout=4)[1], b'')
            self.assertEqual(duplicate.returncode, 0)
        self.client()
        public = self.root / 'public'
        public.mkdir()
        public.chmod(0o755)
        link = self.root / 'link'
        link.symlink_to(self.path.parent)
        file = self.path.parent / 'regular'
        file.write_text('safe')
        for bad in (public / 'sock', link / 'sock', file):
            proc = self.start(bad)
            self.assertIn(b'PermissionError', proc.communicate(timeout=4)[1])
        self.assertEqual(file.read_text(), 'safe')
        with socket.socket(socket.AF_UNIX) as live:
            alternate = self.path.parent / 'alternate'
            live.bind(str(alternate))
            live.listen()
            inode = alternate.stat().st_ino
            self.assertEqual(self.start(alternate).communicate(timeout=4)[1], b'')
            self.assertEqual(alternate.stat().st_ino, inode)


if __name__ == '__main__':
    if sys.argv[1:2] == ['-e']:
        fake_worker()
    else:
        unittest.main()
