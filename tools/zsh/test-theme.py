import errno
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import tempfile
import termios
import time


root = Path(__file__).resolve().parent / 'conf.d'
query = b'\x1b]11;?\x1b\\'
light = b'\x1b]11;rgb:ffff/ffff/ffff\x1b\\'
dark = b'\x1b]11;rgb:00/00/00\a'
setup = '''
source "$1/theme-detect.zsh"
source "$1/lg.zsh"
source "$1/k9s.zsh"
defaults() { return 0 }
_zsh_cache_write() { print disk-write }
_fzf_theme_apply() { print repaint }
print ready
'''


def run(home, script, answers=(), pending=b'', after=b''):
    pid, fd = pty.fork()
    if not pid:
        env = dict(HOME=str(home), PATH=f'{home}/bin:/bin:/usr/bin', XDG_CONFIG_HOME=str(home))
        os.execve(shutil.which('zsh'), ['zsh', '-fc', setup + script, 'test', str(root)], env)
    original = termios.tcgetattr(fd)
    data = b''
    sent = 0
    deadline = time.monotonic() + 5
    try:
        if pending:
            os.write(fd, pending)
        while True:
            assert select.select([fd], [], [], max(0, deadline - time.monotonic()))[0], data
            try:
                chunk = os.read(fd, 4096)
            except OSError as err:
                if err.errno != errno.EIO:
                    raise
                break
            if not chunk:
                break
            data += chunk
            if after and b'waiting-for-key' in data:
                os.write(fd, after)
                after = b''
            if data.count(query) > sent:
                assert b'ready' in data.split(query)[0] and sent < len(answers), data
                answer = answers[sent]
                if isinstance(answer, list):
                    for delay, part in answer:
                        time.sleep(delay)
                        os.write(fd, part)
                elif answer:
                    os.write(fd, answer)
                sent += 1
        assert termios.tcgetattr(fd) == original, data
    finally:
        os.close(fd)
        if time.monotonic() >= deadline:
            os.kill(pid, signal.SIGKILL)
        _, status = os.waitpid(pid, 0)
    assert status == 0 and sent == len(answers), (status, data)
    return data.replace(query, b'')


with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp)
    (home / 'k9s/skins').mkdir(parents=True)
    (home / 'bin').mkdir()
    for name in ['echo', 'true', 'ln', 'stty', 'readlink']:
        (home / 'bin' / name).symlink_to(shutil.which(name))
    (home / 'bin/lazygit').symlink_to('echo')
    (home / 'bin/k9s').symlink_to('true')
    skin = home / 'k9s/skins/solarized.yaml'
    data = run(home, '''
lg
k9s
print "skin=$(readlink $HOME/k9s/skins/solarized.yaml)"
TMUX_PANE=%2
k9s
lg
(( SECONDS += 61 ))
lg
''', [light, dark, light])
    assert data.count(b'theme-light.yml') == 2 and b'theme-dark.yml' in data, data
    assert b'skin=solarized-light.yaml' in data and os.readlink(skin) == 'solarized-dark.yaml'
    data = run(home, 'lg; TTY=${TTY:h}/./${TTY:t}; lg', [dark, light])
    assert b'theme-dark.yml' in data and b'theme-light.yml' in data, data
    data = run(home, 'lg; k9s; (( SECONDS += 6 )); lg', [None, light])
    assert b'theme-dark.yml' in data and b'theme-light.yml' in data, data
    data = run(home, 'lg; term-theme dark; unset DP_TERM_BG; lg; term-theme; lg', [light, dark, light])
    assert data.count(b'repaint') == 2 and data.count(b'disk-write') == 1, data
    assert data.count(b'theme-light.yml') == 2 and b'theme-dark.yml' in data, data
    data = run(home, 'lg </dev/null; lg >/dev/null; DP_TERM_BG=light lg; LG_THEME=dark lg')
    assert data.count(b'theme-dark.yml') == 2 and b'theme-light.yml' in data, data
    read_key = 'lg; read -r -k 1 -t 1 key && print key=$key'
    for answers, pending in [([], b'x'), ([b'x'], b''), ([light + b'x'], b'')]:
        data = run(home, read_key, answers, pending)
        assert b'key=x' in data, data
    data = run(home, 'lg; print waiting-for-key; read -r -k 1 -t 1 key && print key=$key', [None], after=b'x')
    assert b'key=x' in data, data
    for split in [11, 19]:
        data = run(home, read_key, [[(0.5, light[:split]), (0.15, light[split:] + b'x')]])
        assert b'theme-light.yml' in data and b'key=x' in data, data
    data = run(home, 'lg; print rc=$?', [b'\x03'])
    assert b'rc=130' in data and b'theme-' not in data, data
    print('PASS: isolated PTY replies, timeout, input, interrupt, overrides, redirection, pane and expiry')
