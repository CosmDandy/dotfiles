import base64
import os
from pathlib import Path
import pty
import re
import shutil
import subprocess as sp
import tempfile

root = Path(__file__).resolve().parents[2]
env = {k: v for k, v in os.environ.items() if not k.startswith(('REX_', 'ANSIBLE_'))}
env.update(DOTFILES_DIR=str(root), TERM='xterm-256color', ANSIBLE_CONFIG='/dev/null')
cmd = ['zsh', '-fc', 'source "$DOTFILES_DIR/tools/zsh/conf.d/activity.zsh"; activity "$@"', 'test']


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
