import json
import os
from pathlib import Path
import subprocess as sp
import tempfile
import time

script = Path(__file__).with_name('titles.lua').resolve()
env = {k: v for k, v in os.environ.items() if not k.startswith('REX_')}


def wait(check):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        assert server.poll() is None
        if watcher:
            assert watcher.poll() is None
        if check():
            return
        time.sleep(.1)
    raise AssertionError('timeout: ' + str(labels() if watcher else endpoint))


def call(*args):
    return sp.check_output([*cli, *args], env=env, text=True, timeout=5).strip()


def labels():
    view = json.loads(call('session', 'inspect', sid, '--json'))
    return [view['label'], *(window['label'] for window in view['windows'])]


def status(block, state):
    call('send', '-b', block, f"printf '\\033]7501;app=pi:state={state}\\007'")
    call('send-key', '-b', block, 'enter')


with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
    endpoint = 'unix://' + tmp + '/server.sock'
    cli = ['rex', '-S', endpoint, '--autostart=false']
    server = sp.Popen(['rex', 'server', 'run', '--config', tmp + '/none', '--listen', endpoint,
                       '--state-dir', tmp + '/state', '--restore=false', '--log-level', 'warn'], env=env)
    watcher = None
    try:
        wait(lambda: Path(tmp, 'server.sock').exists())
        shell = ['--json', '--shell=none', '--', '/bin/zsh', '-f']
        created = json.loads(call('new', 'dotfiles', *shell))
        sid = created['session_id']
        first = created['initial_windows'][0]['block_ids'][0]
        status(first, 'working')
        watcher = sp.Popen([*cli, 'do', str(script), '--all', '--fail-fast'], env=env)
        wait(lambda: labels() == ['dotfiles', 'pi'])
        second = json.loads(call('window', 'new', '-s', sid, 'Review', *shell))['block_ids'][0]
        status(first, 'done')
        wait(lambda: labels() == ['dotfiles · ○ 1', 'pi · ○', 'Review'])
        status(second, 'blocked')
        wait(lambda: labels() == ['dotfiles · ○ 1 2', 'pi · ○', 'Review · ○'])
        call('focus', '-s', sid, first)
        wait(lambda: labels() == ['dotfiles · ○ 2', 'pi', 'Review · ○'])
        call('focus', '-s', sid, second)
        call('session', 'rename', sid, 'repo')
        wait(lambda: labels() == ['repo · ○ 2', 'pi', 'Review · ○'])
        call('block', 'close', first)
        wait(lambda: labels() == ['repo · ○ 1', 'Review · ○'])
        status(second, 'working')
        wait(lambda: labels() == ['repo', 'Review'])
        status(second, 'done')
        wait(lambda: '"done"' in call('block', 'call', '-b', second, 'program_status'))
        assert labels() == ['repo', 'Review']
        third = json.loads(call('window', 'new', '-s', sid, *shell))['block_ids'][0]
        status(third, 'working')
        wait(lambda: labels() == ['repo', 'Review', 'pi'])
        split = json.loads(call('split', '-s', sid, '-b', third, *shell))['block_ids'][0]
        status(third, 'done')
        wait(lambda: labels() == ['repo · ○ 2', 'Review', 'zsh · ○'])
        call('focus', '-s', sid, third)
        wait(lambda: labels() == ['repo', 'Review', 'pi'])
        call('focus', '-s', sid, split)
        wait(lambda: labels()[-1].startswith('Window '))
        print('PASS: Rex session and tab labels, pane focus, blocked input, renumbering and manual names')
    finally:
        for process in [watcher, server]:
            if process and process.poll() is None:
                process.terminate()
                process.wait(timeout=5)
