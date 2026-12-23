import base64
import os
import re
import subprocess as sp
import sys


socket_args = ['-S', sys.argv[2]] if len(sys.argv) == 3 else []
osc = b'\x1b]7501;'
packet = re.compile(rb'\x1b\]7501;([a-zA-Z0-9_./:=+%-]{1,4096})(?:\x07|\x1b\\)')


def tmux(*args):
    return sp.check_output(['tmux', *socket_args, *args], stderr=sp.DEVNULL, timeout=2).splitlines()


def scope(pid, pane):
    return b'm' + pid + b'p' + pane[1:]


def report(body, prefix):
    fields = dict(pair.split(b'=', 1) for pair in body.split(b':') if b'=' in pair)
    key = fields.pop(b'id', b'main')
    if not re.fullmatch(rb'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*', key):
        return b''
    if fields.get(b'state') not in (b'idle', b'working', b'blocked', b'error', b'done', b'clear'):
        return b''
    data = b''.join(b':' + k + b'=' + fields[k] for k in (b'app', b'state', b'kind', b'title', b'msg', b'progress') if k in fields)
    return osc + b'id=' + prefix + b'/' + key + data + b'\x07'


def send(pane=None, events=()):
    query = ['list-clients', '-F', '#{client_tty} #{session_id} #{pid} #{pane_id} #{?#{E:@pi-title},pi,tmux}']
    if pane:
        query.extend([';', 'list-panes', '-a', '-F', '#{session_id} #{pane_id}'])
    rows = tmux(*query)
    sessions = set()
    if pane:
        for row in rows:
            if row.startswith(b'$'):
                session, candidate = row.split()
                if candidate == pane:
                    sessions.add(session)
    for row in rows:
        if not row.startswith(b'/dev/'):
            continue
        tty, session, pid, active, app = row.split()
        if pane and session not in sessions:
            continue
        focus = base64.b64encode(scope(pid, active))
        data = osc + b'id=focus:app=tmux:state=idle:title=' + focus + b'\x07'
        if pane:
            data += b''.join(report(event, scope(pid, pane)) for event in events)
        if not pane or (pane == active and any(b'id=location:' in event for event in events)):
            data += osc + b'app=' + app + b':state=idle\x07'
        try:
            fd = os.open(tty, os.O_WRONLY | os.O_NOCTTY | os.O_NONBLOCK | os.O_NOFOLLOW)
            try:
                if os.isatty(fd) and os.fstat(fd).st_uid == os.getuid():
                    os.write(fd, data)
            finally:
                os.close(fd)
        except OSError:
            continue


def relay(pane):
    buf = b''
    while chunk := os.read(0, 65536):
        buf += chunk
        events = packet.findall(buf)
        start = buf.rfind(osc)
        if start >= 0 and len(buf) - start < 4110 and b'\x07' not in buf[start:] and b'\x1b\\' not in buf[start:]:
            buf = buf[start:]
        else:
            buf = buf[-(len(osc) - 1):]
        if events:
            try:
                send(pane, events)
            except (sp.CalledProcessError, sp.TimeoutExpired):
                continue


if len(sys.argv) == 3:
    relay(sys.argv[1].encode())
else:
    send()
