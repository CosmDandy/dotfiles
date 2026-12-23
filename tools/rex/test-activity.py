import base64
import json
import os
import re
from pathlib import Path
import subprocess as sp
import shlex
import tempfile
import time

script = Path(__file__).with_name('activity.lua').read_text()
env = {k: v for k, v in os.environ.items() if not k.startswith('REX_')}


def wait(check):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        assert server.poll() is None
        if watcher:
            assert watcher.poll() is None
        if check():
            return
        time.sleep(.05)
    raise AssertionError((labels(), log.read_text() if log.exists() else 'no events'))


def call(*args):
    return sp.check_output([*cli, *args], env=env, text=True, timeout=5).strip()


def labels():
    view = json.loads(call('session', 'inspect', sid, '--json'))
    return [view['label'], *(window['label'].replace('\u2063', '') for window in view['windows'])]


def status(block, state, app='pi', key='', title='', msg='', progress=None):
    report = f'app={app}:state={state}' + (f':id={key}' if key else '')
    for k, value in [('title', title), ('msg', msg)]:
        if value:
            report += ':' + k + '=' + base64.b64encode(value.encode()).decode()
    if progress is not None:
        report += f':progress={progress}'
    call('send', '-b', block, f"printf '\\033]7501;{report}\\007'")
    call('send-key', '-b', block, 'enter')


with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
    env['HOME'] = tmp
    log = Path(tmp, 'events')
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
        second = json.loads(call('window', 'new', '-s', sid, 'Review', *shell))['block_ids'][0]
        scheduler = '''
local handlers, timers = {}, {}
local now, reads, unread = 0, 0, 0
local revision, written = 1, 2
local rex = {
    on = function(name, fn) handlers[name] = fn end,
    after = function(delay, fn)
        if delay > 0 then table.insert(timers, {at=now + delay * 1000, run=fn}) end
    end,
    every = function() end,
    call = function(method, args)
        if method == 'session.view' then
            reads = reads + 1
            local pane = {block_id='b', creator_name='com.superlogical.terminal'}
            local window = {window_id='window:12345678', label='Window 12345678',
                focused_block_id='b', layers={{blocks={pane}}}}
            return {revision=revision, active_window_id='other', windows={window}}
        elseif method == 'client.list' then
            return {clients={{info={kind='app', platform='macos'}, connection_state='connected', session_ids={'s'}}}}
        elseif method == 'client.perform' then
            assert(args.action == 'client.tab.unread' and args.args.block_id == 'b' and args.args.unread)
            unread = unread + 1
            return {}
        end
        assert(method == 'session.set_window_label', method)
        return {revision=written}
    end,
}
local function advance(ms)
    while #timers > 0 do
        table.sort(timers, function(a, b) return a.at < b.at end)
        if timers[1].at > ms then break end
        local timer = table.remove(timers, 1)
        now = timer.at
        timer.run()
    end
    now = ms
end
'''
        timing = '''
local ctx = {session_id='s', block_id='b'}
local changed = handlers.session_view_changed
local function status(state)
    handlers['terminal.program_status_changed'](ctx, {record={app='pi', state=state, msg='task'}})
end
blocks.b = {records={}, routes={}}
status('working')
advance(15)
status('error')
advance(79)
assert(unread == 0)
advance(85)
status('working')
advance(250)
assert(unread == 1)
reads = 0
status('working')
advance(270)
assert(reads == 1)
changed(ctx, {revision=2})
advance(350)
assert(reads == 1)
revision, written = 3, 5
for i=1,20 do changed(ctx, {revision=3}) end
advance(370)
assert(reads == 2)
changed(ctx, {revision=4})
advance(450)
assert(reads == 3)
handlers['terminal.title_changed'](ctx, {title='changed'})
handlers.session_removed(ctx)
advance(600)
assert(reads == 3 and #timers == 0)
'''
        call('do', '-s', sid, '-e', scheduler + script + timing)
        print('PASS: first frame, label revisions, concurrent changes, burst and alert batching, session removal')
        fixture = '''
local call = rex.call
local function log(line)
    local f = assert(io.open(rex.args.file, 'a'))
    f:write(line .. '\\n')
    f:close()
end
rex.call = function(method, args)
    if method == 'client.list' then
        local function client(id,session)
            return {client_id=id,info={kind='app',platform='macos'},connection_state='connected',session_ids={session}}
        end
        return {clients={{connection_state='connected'},client('here',rex.args.sid),client('other','unrelated')}}
    elseif method == 'client.perform' then
        assert(args.action == 'client.tab.unread' and args.args.unread == true)
        assert(args.client_id == 'here' and args.session_id == rex.args.sid)
        log(args.args.block_id)
        return {}
    end
    return call(method,args)
end
rex.after(0,function() log('ready') end)
'''
        gallery = Path(__file__).with_name('demo.zsh').read_text()
        scenes = re.findall(r"^\s*'([a-z0-9]+)\|([^|]+)\|[^']+'$", gallery, re.M)
        assert len(dict(scenes)) == 38 and not {'claude', 'codex'} & dict(scenes).keys()
        checks = '''
local remote = {mux=true, process={name='ssh'}, ssh='󰆧 sandbox', title=''}
local old = {records={}, routes={}}
update(old, 'm1p2/main', {app='pi', state='done', msg='fix login'}, true)
remote.pi = old.routes['m1p2/'].pi
assert(caption(remote, nil, nil, 18) == '󰆧 sandbox · pi · fix login' .. marker)
assert(caption({process={name='node'}, title='pi · fix login'}, nil, nil, 24) == 'pi · fix login' .. marker)
for _, scene in ipairs(rex.args.scenes) do
    local item = { app = scene[1], state = 'working', msg = '', title = '' }
    item.started = os.time() - 2
    assert(caption({}, nil, item, 24) == scene[2] .. marker, scene[1])
    item.progress = 65
    assert(caption({}, nil, item, 24) == scene[2] .. ' · 65%' .. marker, scene[1])
    item.started = os.time() - 70
    local minutes = ({nix=true, terraform=true, ansible=true, scp=true, rsync=true})[scene[1]]
    assert(caption({}, nil, item, 24) == scene[2] .. ' · 65%' .. (minutes and ' · 1m' or '') .. marker, scene[1])
    item.progress = nil
    for _, state in ipairs({'done', 'error'}) do
        item.state = state
        assert(caption({}, nil, item, 24) == scene[2] .. marker, scene[1])
        assert(caption({}, 'Review', item, 24) == 'Review', scene[1])
    end
end
for app, key in pairs({ docker = 'build', glab = 'ci', gh = 'ci' }) do
    local item = { app = app, key = key, state = 'working', started = os.time() - 65, msg = '', title = '' }
    assert(caption({}, nil, item, 24):find(' · 1m', 1, true))
end
'''
        watcher = sp.Popen([*cli, 'do', '-e', fixture + script + checks, '--all', '--fail-fast',
                            '--args', json.dumps({'file': str(log), 'sid': sid, 'scenes': scenes})], env=env)
        wait(lambda: log.exists() and 'ready' in log.read_text())
        status(second, 'blocked')
        status(second, 'error')
        wait(lambda: labels()[2] == 'Review')
        status(second, 'blocked')
        wait(lambda: labels()[2] == 'Review')
        status(first, 'working', msg='Fix auth')
        wait(lambda: labels()[1] == 'pi · Fix auth')
        status(first, 'done')
        wait(lambda: labels()[1] == 'pi')
        status(first, 'done')
        status(first, 'working', 'shell', 'short')
        status(first, 'done', 'shell', 'short')
        status(first, 'working', 'glab', 'ci', progress=65)
        wait(lambda: labels()[1] == 'GitLab · 65%')
        status(first, 'blocked', 'glab', 'ci')
        wait(lambda: labels()[1] == 'GitLab')
        status(first, 'error', 'glab', 'ci')
        wait(lambda: len(log.read_text().splitlines()) >= 4)
        assert labels()[1] == 'GitLab'
        call('focus', '-s', sid, first)
        status(second, 'done')
        wait(lambda: len(log.read_text().splitlines()) >= 5)
        wait(lambda: labels()[1] != 'GitLab')
        wait(lambda: labels()[2] == 'Review')
        assert labels()[0] == 'dotfiles'
        assert json.loads(call('session', 'inspect', sid, '--json'))['windows'][1]['label'] == 'Review'
        assert log.read_text().splitlines() == ['ready', first, first, first, second], log.read_text()
        status(first, 'working', 'ansible', 'command', msg='Play 1 · Task 3/8 · setup')
        wait(lambda: labels()[1] == 'Ansible · 3/8')
        status(first, 'done', 'ansible', 'command')
        wait(lambda: labels()[1] == 'Ansible')
        wait(lambda: labels()[1] != 'Ansible')
        status(first, 'done', 'glab', 'ci')
        wait(lambda: labels()[1] == 'GitLab')
        status(first, 'idle', 'glab', 'ci')
        status(first, 'idle', 'shell', 'location', title='frontend')
        wait(lambda: labels()[1] == 'frontend')
        status(first, 'idle', 'ssh', 'connection', title='PROD · db-01')
        wait(lambda: labels()[1] == '⚠ PROD · db-01')
        status(first, 'idle', 'shell', 'location', title='backend')
        status(first, 'idle', 'ssh', 'connection', title='dev-01')
        wait(lambda: labels()[1] == '󰒋 dev-01')
        status(first, 'idle', 'devpod', 'connection', title='cloud-lab')
        wait(lambda: labels()[1] == '󰆧 cloud-lab')
        status(first, 'idle', 'ssh', 'connection', title='dev-01')
        status(first, 'working', 'ansible', 'command', msg='Play 1 · Task 3/8 · setup')
        wait(lambda: labels()[1] == '󰒋 dev-01 · Ansible · 3/8')
        status(first, 'error', 'docker', 'command')
        wait(lambda: labels()[1] == '󰒋 dev-01 · Docker')
        status(first, 'idle', 'docker', 'command')
        status(first, 'idle', 'ssh', 'connection')
        wait(lambda: labels()[1] == 'backend')
        for app, label in [('nix', 'Nix'), ('brew', 'Homebrew'), ('softwareupdate', 'Command Line Tools'),
                           ('mas', 'App Store'), ('apt-get', 'APT'), ('nvim', 'Neovim'), ('zinit', 'zinit')]:
            status(first, 'working', app, 'upd')
            wait(lambda: labels()[1] == label)
        status(first, 'clear', 'zinit', 'upd')
        wait(lambda: labels()[1] == 'backend')
        status(first, 'working', 'nix', 'upd')
        wait(lambda: labels()[1] == 'Nix')
        status(first, 'done', 'upd', 'upd')
        wait(lambda: labels()[1] == 'upd')
        wait(lambda: labels()[1] == 'backend')
        root = Path(__file__).resolve().parents[2]
        def execute(command):
            call('send', '-b', first, command)
            call('send-key', '-b', first, 'enter')
        repo = Path(tmp, 'project')
        sp.run(['git', 'init', '-q', '-b', 'feat/test', repo], check=True)
        execute(f'cd {repo}; source {shlex.quote(str(root / "tools/zsh/conf.d/terminal-context.zsh"))}')
        wait(lambda: labels()[1] == 'project')
        execute('ACTIVITY_PROD_HOSTS=db-01; _terminal_connection "ssh -p 2222 user@db-01"; sleep 2')
        wait(lambda: labels()[1] == '⚠ PROD · db-01')
        wait(lambda: labels()[1] == 'project')
        watcher.terminate()
        watcher.wait(timeout=5)
        watcher = sp.Popen(watcher.args, env=env)
        execute('mkdir src && cd src')
        wait(lambda: labels()[1] == 'src')
        execute('cd ..')
        wait(lambda: labels()[1] == 'project')
        execute(f'nvim -u NONE -i NONE -c "luafile {root}/tools/nvim/lua/config/options.lua" main.go')
        wait(lambda: labels()[1] == 'nvim · main.go')
        execute(':tabnew')
        wait(lambda: labels()[1] == 'nvim')
        execute(':tabclose')
        wait(lambda: labels()[1] == 'nvim · main.go')
        execute(':setfiletype oil')
        wait(lambda: labels()[1] == 'nvim')
        execute(':qa!')
        wait(lambda: labels()[1] == 'project')
        print('PASS: native Rex events, focus, deduplication, timers, SSH, Git, Neovim, manual labels and restoration')
        Path(tmp, '.dotfiles').symlink_to(root)
        socket = tmp + '/tmux.sock'
        def mux(*args):
            return sp.check_output(['tmux', '-S', socket, *args], env=env, text=True, timeout=4).strip()
        def send(pane, command):
            mux('send-keys', '-t', pane, command, 'Enter')
        execute(f'HOME={tmp} tmux -S {socket} -f {root}/tools/tmux/.tmux.conf new-session "/bin/zsh -f"')
        def attached(pane):
            result = sp.run(['tmux', '-S', socket, 'list-clients', '-F', '#{pane_id}'], env=env,
                            text=True, capture_output=True, timeout=4)
            return result.returncode == 0 and result.stdout.strip() == pane
        try:
            wait(lambda: labels()[1] == 'tmux' and attached('%0'))
            mux('new-window', '-d', '/bin/zsh -f')
            wait(lambda: mux('list-panes', '-a', '-F', '#{pane_pipe}').splitlines() == ['1', '1'])
            send('%0', f'source {root}/tools/zsh/conf.d/terminal-context.zsh')
            wait(lambda: labels()[1] == 'project')
            assert mux('show-environment', '-g', 'PI_PROGRAM_STATUS') == 'PI_PROGRAM_STATUS=1'
            mux('split-window', '-d', '/bin/zsh -f')
            send('%2', r"printf '\033]7501;app=terraform:sta'; sleep .2; printf 'te=working\007'")
            mux('select-pane', '-t', '%2')
            wait(lambda: labels()[1] == 'Terraform')
            mux('select-pane', '-t', '%0')
            wait(lambda: labels()[1] == 'project')
            mux('select-pane', '-t', '%2', ';', 'select-pane', '-t', '%0', ';', 'select-pane', '-t', '%2')
            wait(lambda: labels()[1] == 'Terraform')
            mux('kill-pane', '-t', '%2')
            wait(lambda: labels()[1] == 'project')
            send('%1', r"printf '\033]7501;app=pi:state=blocked\033\\'")
            wait(lambda: log.read_text().splitlines()[-1] == first)
            assert labels()[1] == 'project'
            mux('select-window', '-t', ':2')
            wait(lambda: labels()[1] == 'pi')
            mux('select-window', '-t', ':1')
            wait(lambda: labels()[1] == 'project')
            send('%0', f'source {root}/tools/zsh/conf.d/activity.zsh; nix() {{ sleep 3; }}; activity nix build')
            wait(lambda: labels()[1] == 'Nix')
            mux('select-window', '-t', ':2')
            wait(lambda: labels()[1] == 'pi')
            mux('detach-client', '-s', mux('display-message', '-p', '#{session_id}'))
            wait(lambda: labels()[1] == 'project')
            before = log.read_text()
            assert not mux('list-clients')
            send('%1', r"printf '\033]7501;app=pi:state=error\007'; tmux wait-for -S emitted")
            mux('wait-for', 'emitted')
            wait(lambda: mux('display-message', '-pt', '%0', '#{pane_current_command}') == 'zsh')
            execute(f'HOME={tmp} tmux -S {socket} attach')
            wait(lambda: labels()[1] == 'tmux' and attached('%1'))
            send('%1', r"printf '\033]7501;app=pi:state=working\007'")
            wait(lambda: labels()[1] == 'pi')
            assert log.read_text() == before
            print('PASS: tmux visible and hidden windows, splits, detach and reattach without replay')
            def active_app():
                records = json.loads(call('block', 'call', '-b', first, 'program_status'))['records']
                return next((r.get('app') for r in records if not r.get('id')), None)
            mux('set', '@devpod', 'cloud-lab')
            send('%1', r"printf '\033]0;pi · fix login\007'; sleep 25")
            wait(lambda: labels()[1] == '󰆧 cloud-lab · pi · fix login')
            mux('select-pane', '-t', '%1', '-T', 'pi · second task')
            wait(lambda: labels()[1] == '󰆧 cloud-lab · pi · second task' and active_app() == 'pi')
            for state in ('blocked', 'done', 'error'):
                before = log.read_text()
                sp.run([os.sys.executable, root / 'tools/tmux/activity.py', '%1', socket],
                       input=f'\x1b]7501;id=live-other:app=pi:state={state}\x07'.encode(), env=env, check=True)
                wait(lambda: log.read_text() == before + first + '\n')
                assert labels()[1] == '󰆧 cloud-lab · pi · second task'
            for title in ('pi · ◉ 2 · second task', 'pi · ◉ 1 · Live sessions', 'pi · second task'):
                mux('select-pane', '-t', '%1', '-T', title)
                wait(lambda: labels()[1] == '󰆧 cloud-lab · ' + title and active_app() == 'pi')
            mux('select-window', '-t', ':1')
            wait(lambda: labels()[1] == '󰆧 cloud-lab' and active_app() == 'tmux')
            print('PASS: DevPod tab follows active Pi, hidden live sessions notify without taking the title')
        finally:
            mux('kill-server')
    finally:
        for process in [watcher, server]:
            if process and process.poll() is None:
                process.terminate()
                process.wait(timeout=5)
