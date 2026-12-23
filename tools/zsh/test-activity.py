import base64
import os
from pathlib import Path
import pty
import re
import select
import shutil
import subprocess as sp
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[2]
env = {k: v for k, v in os.environ.items() if not k.startswith(('REX_', 'ANSIBLE_'))}
env.update(DOTFILES_DIR=str(root), TERM='xterm-256color', ANSIBLE_CONFIG='/dev/null')
cmd = ['zsh', '-fc', 'source "$DOTFILES_DIR/tools/zsh/conf.d/activity.zsh"; activity "$@"', 'test']


def context(kind, app, title):
    return f'\x1b]7501;id={kind}:app={app}:state=idle:title='.encode() + base64.b64encode(title.encode()) + b'\x07'


with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    (home / 'plain').mkdir()
    (home / 'два слова').mkdir()
    script = r'''
        source "$DOTFILES_DIR/tools/zsh/conf.d/terminal-context.zsh"
        base64() { print base64 >&2; command base64 }
        tr() { print tr >&2; command tr "$@" }
        unset ACTIVITY_ENV ACTIVITY_PROD_HOSTS
        TERM=dumb _terminal_location
        _terminal_location >/dev/null
        _terminal_location
        _terminal_location
        cd plain && _terminal_location
        cd '../два слова' && _terminal_location
        _terminal_location
        ACTIVITY_ENV=prod
        _terminal_location
        _terminal_connection 'ssh user@host'
        _terminal_location
        _terminal_location
        unset ACTIVITY_ENV
        _terminal_location
        cd / && _terminal_location
        source "$DOTFILES_DIR/tools/zsh/conf.d/devpod.zsh"
        _dp_master_state() { print present }
        _dp_tmux_mode() { print on }
        _dp_snap_state() { print unknown }
        _dp_log() { : }
        ssh() { if [[ $1 == -G ]]; then print 'proxycommand devpod'; fi }
        ds sandbox
        _terminal_location
        ds sandbox hostname
        [[ $parameters[_terminal_location_osc] != *export* && $parameters[_terminal_location_name] != *export* ]]
    '''
    master, slave = pty.openpty()
    try:
        proc = sp.run(['zsh', '-efc', script], cwd=home, env=dict(env, HOME=str(home)),
                      stdout=slave, stderr=sp.PIPE, check=True, timeout=10)
        os.set_blocking(master, False)
        raw = os.read(master, 65536)
    finally:
        os.close(slave)
        os.close(master)
    location = lambda name: context('location', 'shell', name)
    prod = location('PROD · два слова')
    expected = (location('~') * 2 + location('plain') + location('два слова') * 2 + prod
                + context('connection', 'ssh', 'PROD · host')
                + b'\x1b]7501;id=connection:app=ssh:state=idle\x07\x1b]7501;id=connection:app=ssh:state=clear\x07'
                + prod * 2 + location('два слова') + location('/')
                + context('connection', 'devpod', 'sandbox')
                + b'\x1b]7501;id=connection:app=ssh:state=idle\x07\x1b]7501;id=connection:app=ssh:state=clear\x07'
                + location('/'))
    assert raw == expected, raw
    assert sorted(proc.stderr.splitlines()) == [b'base64'] * 8 + [b'tr'] * 8, proc.stderr
print('PASS: cached locations, SSH and interactive ds lifecycle without one-off command reports')


def run(args, code):
    with tempfile.TemporaryFile() as output:
        master, slave = pty.openpty()
        try:
            proc = sp.run(cmd + args, env=env, stdin=sp.DEVNULL, stdout=output, stderr=slave, timeout=15)
            output.seek(0)
            stdout = output.read()
            assert proc.returncode == code, (proc.returncode, stdout)
            assert b'\x1b]7501' not in stdout
            os.set_blocking(master, False)
            raw = os.read(master, 65536)
            reports = re.findall(rb'\x1b\]7501;([^\x07]+)\x07', raw)
            assert reports, raw
            return [dict(pair.split('=', 1) for pair in report.decode().split(':')) for report in reports]
        finally:
            os.close(slave)
            os.close(master)


with tempfile.TemporaryDirectory() as tmp:
    for app in 'opencode terraform nix nomad sops docker orb devpod limactl tailscale curl ssh scp rsync git gh glab nvim go python node brew uv psql sqlite3 btop top zsh bash yazi bat tmux atuin fzf jq direnv lima python3 npm npx'.split():
        stub = Path(tmp, app)
        stub.write_text('#!/bin/sh\nexit 0\n')
        stub.chmod(0o700)
        rows = run([str(stub), 'private-argument'], 0)
        assert [(row['app'], row['state']) for row in rows] == [(app, 'working'), (app, 'done')], rows
        assert 'private-argument' not in str(rows)
print('PASS: activity app identities and argument privacy')

for code, expected in [(0, 'done'), (3, 'error'), (130, 'clear')]:
    rows = run(['sh', '-c', f'exit {code}'], code)
    assert [r['state'] for r in rows] == ['working', expected], rows
    assert all(r['app'] == 'shell' for r in rows)
with tempfile.TemporaryDirectory() as tmp:
    for name, arg, key in [('docker', 'build', 'build'), ('docker', 'ps', 'command'), ('gh', 'run', 'ci')]:
        stub = Path(tmp, name)
        stub.write_text('#!/bin/sh\nexit 0\n')
        stub.chmod(0o700)
        assert [row['id'] for row in run([str(stub), arg], 0)] == [key, key]
    terraform = Path(tmp, 'terraform')
    terraform.write_text('#!/bin/sh\nexit 2\n')
    terraform.chmod(0o700)
    assert run([str(terraform), 'plan', '-detailed-exitcode'], 2)[-1]['state'] == 'done'
    assert run([str(terraform), 'plan'], 2)[-1]['state'] == 'error'
    if shutil.which('jq'):
        glab = Path(tmp, 'glab')
        glab.write_text('''#!/bin/sh
if [ "$1" = api ]; then
    [ "$3" = 'projects/:id/pipelines/1842/jobs?per_page=100' ] || exit 2
    echo '[{"status":"success"},{"status":"running"}]'
else
    sleep 1
    exit 1
fi
''')
        glab.chmod(0o700)
        original = env['PATH']
        env['PATH'] = tmp + ':' + original
        rows = run(['glab', 'ci', 'status', '--wait', '--pipeline-id', '1842'], 1)
        env['PATH'] = original
        assert [row['state'] for row in rows] == ['working', 'working', 'error'], rows
        assert rows[1]['progress'] == '50'
        print('PASS: GitLab jobs fixture, progress and failure')
assert sp.run(cmd + ['false'], env=env, capture_output=True).stderr == b''
print('PASS: terminal-only reports, clean stdout, exit codes and cancellation')

if shutil.which('tmux'):
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
        socket = tmp + '/server.sock'
        cli = ['tmux', '-S', socket, '-f', '/dev/null']
        fixture = dict(PATH=env['PATH'], HOME=tmp, SHELL='/bin/sh', TERM='xterm-256color')
        clients = []
        def mux(*args):
            return sp.check_output(cli + list(args), env=fixture, cwd=tmp, timeout=5).strip()
        mux('new-session', '-d', '-s', 'one', 'sleep 60')
        try:
            mux('new-session', '-d', '-s', 'two', 'sleep 60')
            for session in ('one', 'one', 'two'):
                master, slave = pty.openpty()
                try:
                    client = sp.Popen(cli + ['attach', '-t', session], env=fixture, cwd=tmp,
                                      stdin=slave, stdout=slave, stderr=slave)
                    clients.append((client, master))
                finally:
                    os.close(slave)
            deadline = time.monotonic() + 6
            while len(mux('list-clients').splitlines()) != 3:
                assert time.monotonic() < deadline
                time.sleep(.05)
            pid = mux('display-message', '-p', '#{pid}')
            for pane in (0, 1):
                states = [b'blocked', b'error', b'clear']
                packets = b''.join(b'\x1b]7501;app=pi:state=' + state + b'\x07' for state in states)
                sp.run([sys.executable, '-S', root / 'tools/tmux/activity.py', f'%{pane}', socket],
                       input=packets, env=fixture, cwd=tmp, check=True, timeout=5)
                for index, (_, master) in enumerate(clients):
                    raw = b''
                    while select.select([master], [], [], .05)[0]:
                        raw += os.read(master, 65536)
                    scope = b'm' + pid + b'p' + str(pane).encode()
                    if (index == 2) == (pane == 1):
                        assert b'id=focus:app=tmux:state=idle:title=' + base64.b64encode(scope) in raw, raw
                        assert re.findall(rb'id=' + scope + rb'/main:app=pi:state=(\w+)', raw) == states, raw
                    else:
                        assert b'\x1b]7501;' not in raw, raw
            print('PASS: isolated tmux, two sessions, three clients and ordered blocked/error/clear')
        finally:
            mux('kill-server')
            for client, master in clients:
                os.close(master)
                client.wait(timeout=5)

if shutil.which('ansible-playbook'):
    with tempfile.TemporaryDirectory() as tmp:
        env['ANSIBLE_CONFIG'] = str(Path(tmp, 'ansible.cfg'))
        Path(env['ANSIBLE_CONFIG']).write_text('[defaults]\n')
        play = Path(tmp, 'fixture.yml')
        play.write_text('''- hosts: localhost
  gather_facts: false
  tasks:
    - name: Do not include private arguments
      ansible.builtin.debug:
        msg: hidden-value
      no_log: true
    - ansible.builtin.debug:
        msg: ok
''')
        rows = run(['ansible-playbook', '--check', '-c', 'local', '-i', 'localhost,', str(play)], 0)
        assert [r['state'] for r in rows] == ['working'] * 3 + ['done'], rows
        assert [base64.b64decode(r['msg']).decode() for r in rows[1:-1]] == [
            'Play 1 · Task 1/2 · private', 'Play 1 · Task 2/2 · debug']
        assert all(r['app'] == 'ansible' and r['id'] == 'command' for r in rows)
        print('PASS: Ansible localhost --check, two tasks, no private task data')
else:
    print('SKIP: ansible-playbook not on PATH')
