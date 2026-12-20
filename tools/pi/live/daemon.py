import asyncio
import base64
import contextlib
import fcntl
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import stat
import subprocess
import sys
import termios
import time


LIMIT = 1024 * 1024
IDLE = 3600


def absolute(value):
    if not isinstance(value, str) or not os.path.isabs(value):
        raise ValueError('Expected an absolute path')
    return Path(value).resolve()


def directory(value):
    path = absolute(value)
    if not path.is_dir():
        raise ValueError('Directory unavailable')
    return str(path)


def history(path):
    if path.suffix != '.jsonl' or not path.is_file():
        raise ValueError('Invalid session file')
    with path.open('rb') as file:
        header = json.loads(file.readline(65536))
    if not isinstance(header, dict) or header.get('type') != 'session':
        raise ValueError('Invalid session header')
    return directory(header.get('cwd'))


def text(value, limit):
    return ''.join(c if c.isprintable() else ' ' for c in value[:limit]).strip()


async def git(cwd, *args, checkout=False):
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env.update(GIT_TERMINAL_PROMPT='0', GIT_NO_LAZY_FETCH='1', GIT_LFS_SKIP_SMUDGE='1',
               GIT_ALLOW_PROTOCOL='file')
    proc = await asyncio.create_subprocess_exec(
        'git', '-c', 'core.hooksPath=/dev/null', *args, cwd=cwd, env=env,
        stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
        stdout=subprocess.DEVNULL if checkout else subprocess.PIPE)
    try:
        async with asyncio.timeout(60 if checkout else 5):
            value = b'' if checkout else await proc.stdout.readline()
            if await proc.wait() != 0:
                return None
            return os.fsdecode(value.removesuffix(b'\n'))
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            await proc.wait()


async def project(cwd):
    common = await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    if not common:
        return cwd, False
    root = Path(common).resolve()
    return str(root.parent if root.name == '.git' else root), True


def dimensions(msg):
    size = msg['rows'], msg['cols']
    if not all(type(n) is int and 0 < n <= 65535 for n in size):
        raise ValueError('Invalid terminal size')
    return size


def controlling_terminal():
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


class Session:
    def __init__(self, server, client, cwd, root, branch, env, file, draft):
        self.server = server
        self.loop = asyncio.get_running_loop()
        self.id = secrets.token_hex(6)
        self.token = secrets.token_hex(32)
        self.env = env
        self.draft = draft
        self.pending = bytearray()
        self.owner = self.worker = self.stopping = None
        self.picker_on_quit = False
        command = [os.environ['PI_LIVE_BIN'], '-e', os.environ['PI_LIVE_WORKER']]
        if file:
            command.extend(['--session', file])
        launch = dict(env, PI_LIVE_SOCKET=server.path, PI_LIVE_ID=self.id,
                      PI_LIVE_TOKEN=self.token, PI_PROGRAM_STATUS='1', TERM='xterm-256color', PWD=cwd)
        self.fd, slave = os.openpty()
        try:
            os.set_blocking(self.fd, False)
            termios.tcsetwinsize(slave, client.size)
            self.proc = subprocess.Popen(command, cwd=cwd, env=launch, stdin=slave, stdout=slave,
                                         stderr=slave, start_new_session=True, preexec_fn=controlling_terminal)
        except BaseException:
            os.close(self.fd)
            raise
        finally:
            os.close(slave)
        self.preview = dict(messages=[], activity='')
        self.row = dict(id=self.id, pid=self.proc.pid, cwd=cwd, project=root, branch=branch,
                        name=Path(cwd).name or 'Pi', status='idle', agents=0, waiting=0,
                        pinned=False, attached=False)
        if file:
            self.row['sessionFile'] = file
        self.touch()
        server.sessions[self.id] = self
        self.loop.add_reader(self.fd, self.output)

    def touch(self):
        self.activity = time.monotonic()
        self.row['updated'] = int(time.time() * 1000)

    def expired(self, now):
        r = self.row
        return (not self.owner and not r['pinned'] and not r['agents'] and not r['waiting']
                and r['status'] not in ('working', 'blocked') and now - self.activity >= IDLE)

    def status(self, msg):
        agents, waiting = msg['agents'], msg['waiting']
        if not all(type(n) is int and n >= 0 for n in (agents, waiting)):
            raise ValueError('Invalid counts')
        state = msg['status']
        if state not in ('idle', 'working', 'blocked', 'error', 'done'):
            raise ValueError('Invalid status')
        if waiting:
            state = 'blocked'
        elif agents and state in ('idle', 'done'):
            state = 'working'
        name = text(msg['name'], 120) or 'Pi'
        messages = [dict(role=m['role'], text=text(m['text'], 1024)) for m in msg.get('messages', [])[-4:]
                    if m['role'] in ('user', 'assistant')]
        preview = dict(messages=messages, activity=text(msg.get('activity', ''), 512))
        update = dict(name=name, status=state, agents=max(agents, waiting), waiting=waiting)
        if msg.get('sessionFile'):
            update['sessionFile'] = str(absolute(msg['sessionFile']))
            parent = msg.get('parentSession')
            update['parentSession'] = str(absolute(parent)) if isinstance(parent, str) and os.path.isabs(parent) else None
        if self.preview != preview:
            self.preview = preview
            for client in self.server.clients:
                if client.watching == self.id:
                    client.send('preview', id=self.id, **preview)
        if all(self.row.get(k) == v for k, v in update.items()):
            return
        previous = self.row['status']
        self.row.update(update)
        self.touch()
        self.server.broadcast()
        if previous != state and state in ('blocked', 'error'):
            for client in self.server.clients:
                if client is not self.owner:
                    title = text(msg.get('title', ''), 120) or f'Session {self.id}'
                    client.send('notice', id=self.id, name=title, status=state)

    def output(self):
        try:
            data = os.read(self.fd, 32768)
        except BlockingIOError:
            return
        except OSError:
            data = b''
        if not data:
            self.loop.remove_reader(self.fd)
        elif self.owner:
            self.owner.send('output', data=base64.b64encode(data).decode())

    def input(self, data):
        if len(self.pending) + len(data) > LIMIT:
            self.owner.close()
            return
        self.touch()
        self.pending.extend(data)
        self.flush()

    def flush(self):
        try:
            if self.pending:
                del self.pending[:os.write(self.fd, self.pending)]
        except BlockingIOError:
            pass
        except OSError:
            self.pending.clear()
        if self.pending:
            self.loop.add_writer(self.fd, self.flush)
        else:
            self.loop.remove_writer(self.fd)

    def redraw(self):
        if self.owner and self.worker:
            self.worker.send('redraw')

    def kill(self, sig):
        with contextlib.suppress(ProcessLookupError):
            os.killpg(self.proc.pid, sig)

    def stop(self, now):
        if self.stopping is None:
            self.stopping = now
            self.kill(signal.SIGTERM)
        elif now - self.stopping >= 2:
            self.kill(signal.SIGKILL)

    def reap(self):
        self.kill(signal.SIGKILL)
        if self.owner:
            show_picker = self.picker_on_quit and len(self.server.sessions) > 1
            self.owner.detach('closed' if show_picker or self.proc.returncode else 'exit')
        if self.worker:
            self.worker.close()
        self.loop.remove_reader(self.fd)
        self.loop.remove_writer(self.fd)
        os.close(self.fd)
        del self.server.sessions[self.id]
        self.server.broadcast()


class Peer:
    def __init__(self, server, writer):
        self.server = server
        self.writer = writer
        self.active = self.worker = self.watching = None
        self.generation = 0

    def send(self, kind, **fields):
        if self.writer.is_closing():
            return
        data = (json.dumps(dict(type=kind, **fields), separators=(',', ':'), ensure_ascii=False) + '\n').encode(errors='backslashreplace')
        if self.writer.transport.get_write_buffer_size() + len(data) > 4 * LIMIT:
            self.close()
            return
        self.writer.write(data)

    def close(self):
        self.writer.transport.abort()

    def listing(self):
        self.send('list', project=self.project, rows=[s.row for s in self.server.sessions.values()])

    def detach(self, reason):
        s = self.active
        if s:
            self.generation += 1
            self.active = s.owner = None
            s.row['attached'] = False
            s.pending.clear()
            s.loop.remove_writer(s.fd)
            s.touch()
            if reason:
                self.send('detached', id=s.id, reason=reason)

    def attach(self, s, force=False):
        if s.stopping is not None:
            raise ValueError('Session closing')
        if self.active is s:
            s.redraw()
            return
        if s.owner and not force:
            self.detach('picker')
            self.send('confirm', id=s.id)
        else:
            termios.tcsetwinsize(s.fd, self.size)
            if s.owner:
                s.owner.detach('taken')
            self.detach(None)
            self.generation += 1
            self.watching = None
            self.active = s
            s.owner = self
            s.row['attached'] = True
            s.touch()
            self.send('attached', id=s.id, generation=self.generation, reconnect=s.worker is not None)
            s.redraw()
        self.server.broadcast()

    async def new(self, msg, source=None):
        generation = self.generation
        try:
            file = None
            if 'sessionFile' in msg:
                file = str(absolute(msg['sessionFile']))
                if msg.get('worktree'):
                    raise ValueError('Cannot move history to a worktree')
                existing = self.server.match(file)
                if existing:
                    return self.attach(existing)
                cwd = history(Path(file))
            else:
                cwd = directory(msg.get('cwd', source.row['cwd'] if source else self.cwd))
            root, repo = await project(cwd)
            branch = ''
            if msg.get('worktree'):
                if not repo:
                    raise ValueError('Worktrees require a Git repository')
                branch = 'pi-' + secrets.token_hex(5)
                target = str(Path(root).with_name(Path(root).name + '-' + branch))
                if await git(cwd, 'worktree', 'add', '-b', branch, target, 'HEAD', checkout=True) is None:
                    raise ValueError('Cannot create Git worktree')
                cwd = target
            elif repo:
                branch = await git(cwd, 'branch', '--show-current') or ''
            if generation != self.generation or self.writer.is_closing():
                return
            target = self.server.match(file) if file else None
            self.attach(target or Session(self.server, self, cwd, root, text(branch, 256),
                                          source.env if source else self.env, file, msg.get('draft') if source else None))
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, termios.error):
            if generation == self.generation:
                self.detach('picker')
                self.send('error', message='Cannot open session. Check the directory, history file or Git worktree.')
                self.server.broadcast()

    async def message(self, msg):
        kind = msg['type']
        if self.worker:
            s = self.worker
            if s.worker is not self:
                return
            if kind == 'status':
                s.status(msg)
            elif kind == 'picker_on_quit':
                s.picker_on_quit = True
            elif s.owner and kind in ('picker', 'exit'):
                s.owner.detach(kind)
                self.server.broadcast()
            elif s.owner and kind == 'new':
                await s.owner.new(msg, s)
        elif kind == 'preview' and not self.active:
            s = self.server.sessions.get(msg.get('id'))
            self.watching = s.id if s else None
            if s:
                self.send('preview', id=s.id, **s.preview)
        elif kind == 'new':
            await self.new(msg)
        elif kind in ('attach', 'pin'):
            s = self.server.sessions.get(msg['id'])
            if not s or s.stopping is not None:
                self.send('error', message='Session no longer available')
            elif kind == 'pin':
                s.row['pinned'] = not s.row['pinned']
                self.server.broadcast()
            else:
                self.attach(s, msg.get('force') is True)
        elif kind == 'detach':
            self.detach('picker')
            self.server.broadcast()
        elif kind == 'resize':
            self.size = dimensions(msg)
            if self.active:
                termios.tcsetwinsize(self.active.fd, self.size)
        elif kind == 'input' and self.active:
            if msg.get('id') == self.active.id and msg.get('generation') == self.generation:
                self.active.input(base64.b64decode(msg['data'], validate=True))

    async def run(self, reader):
        try:
            msg = json.loads(await asyncio.wait_for(reader.readline(), 10))
            if msg['type'] == 'hello':
                self.size = dimensions(msg)
                self.cwd = directory(msg['cwd'])
                self.env = msg['env']
                if not isinstance(self.env, dict) or not all(isinstance(v, str) for v in self.env.values()):
                    return
                self.project, _ = await project(self.cwd)
                self.server.clients.add(self)
                self.listing()
            elif msg['type'] == 'worker':
                s = self.server.sessions[msg['id']]
                if not secrets.compare_digest(msg['token'], s.token):
                    return
                if s.worker:
                    s.worker.close()
                self.worker = s
                s.worker = self
                if s.draft is not None:
                    self.send('draft', text=s.draft)
                    s.draft = None
                s.redraw()
                self.send('journals', files=self.server.journals, forkLimit=LIMIT)
            else:
                return
            while line := await reader.readline():
                await self.message(json.loads(line))
        except (OSError, ValueError, KeyError, TypeError, RuntimeError, termios.error):
            pass
        finally:
            self.close()
            self.server.clients.discard(self)
            if self.active:
                self.detach('picker')
                self.server.broadcast()
            if self.worker and self.worker.worker is self:
                self.worker.worker = None


class Server:
    def __init__(self, path):
        self.path = path
        self.clients = set()
        self.sessions = {}
        self.tasks = set()
        self.journals = []

    def broadcast(self):
        files = [s.row['sessionFile'] for s in self.sessions.values() if s.row.get('sessionFile')]
        if files != self.journals:
            self.journals = files
            for s in self.sessions.values():
                if s.worker:
                    s.worker.send('journals', files=files)
        for client in self.clients:
            client.listing()

    def match(self, file):
        return next((s for s in self.sessions.values() if s.row.get('sessionFile') == file), None)

    def connect(self, reader, writer):
        task = asyncio.create_task(Peer(self, writer).run(reader))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def tick(self, shutdown=False):
        now = time.monotonic()
        for s in list(self.sessions.values()):
            if s.proc.poll() is not None:
                s.reap()
            elif shutdown or s.stopping is not None or s.expired(now):
                s.stop(now)

    async def run(self, sock):
        stop = asyncio.Event()
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            asyncio.get_running_loop().add_signal_handler(sig, stop.set)
        async with await asyncio.start_unix_server(self.connect, sock=sock, limit=LIMIT) as server:
            last_busy = time.monotonic()
            while not stop.is_set():
                self.tick()
                if self.tasks or self.sessions:
                    last_busy = time.monotonic()
                elif time.monotonic() - last_busy >= 3:
                    break
                await asyncio.sleep(.2)
            server.close()
            for task in self.tasks:
                task.cancel()
            await asyncio.gather(*self.tasks, return_exceptions=True)
        while self.sessions:
            self.tick(shutdown=True)
            await asyncio.sleep(.05)


def main(path):
    if not path.is_absolute():
        raise ValueError('Socket path must be absolute')
    path.parent.mkdir(mode=0o700, exist_ok=True)
    info = path.parent.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError('Socket directory must be private')
    lock = os.open(str(path) + '.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(lock, 'rb+') as handle, socket.socket(socket.AF_UNIX) as sock:
        info = os.fstat(lock)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
            raise PermissionError('Unsafe lock path')
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        with contextlib.suppress(FileNotFoundError):
            info = path.lstat()
            if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
                raise PermissionError('Unsafe socket path')
            with socket.socket(socket.AF_UNIX) as probe:
                probe.settimeout(.5)
                try:
                    probe.connect(str(path))
                    return
                except ConnectionRefusedError:
                    path.unlink()
        sock.bind(str(path))
        bound = path.lstat()
        try:
            path.chmod(0o600)
            asyncio.run(Server(str(path)).run(sock))
        finally:
            with contextlib.suppress(FileNotFoundError):
                if os.path.samestat(bound, path.lstat()):
                    path.unlink()


if __name__ == '__main__':
    main(Path(sys.argv[1]))
