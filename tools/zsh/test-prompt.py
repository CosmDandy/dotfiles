import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import statistics
import tempfile
import termios
import time


root = Path(__file__).resolve().parents[2]
zinit = Path(os.environ.get('XDG_DATA_HOME', Path.home() / '.local/share')) / 'zinit'
zsh = shutil.which('zsh')
starship = shutil.which('starship')
atuin = shutil.which('atuin')
assert zsh and starship and atuin and (zinit / 'zinit.git/zinit.zsh').is_file()


def setup(home):
    tools = home / '.dotfiles/tools'
    shutil.copytree(root / 'tools/zsh', tools / 'zsh')
    (tools / 'devpod').mkdir()
    shutil.copy(root / 'tools/devpod/secret-policy.zsh', tools / 'devpod')
    plugins = (tools / 'zsh/plugins.zsh').read_text()
    names = re.findall(r'^zinit light (.+)$', plugins, re.M)
    for subdir in ['zinit.git'] + ['plugins/' + p.replace('/', '---') for p in names]:
        shutil.copytree(zinit / subdir, home / '.local/share/zinit' / subdir,
                        ignore=shutil.ignore_patterns('.git', '*.zwc'))
    (home / 'bin').mkdir()
    (home / 'bin/atuin').symlink_to(atuin)
    (home / 'bin/starship').symlink_to(starship)
    (home / 'bin/git').write_text('#!/bin/sh\nexit 1\n')
    (home / 'bin/git').chmod(0o700)
    (home / '.config/atuin').mkdir(parents=True)
    (home / '.config/atuin/config.toml').write_text('auto_sync = false\nupdate_check = false\n')
    (home / 'kube').write_text('current-context: test-prod\ncontexts:\n- name: test-prod\n  context: {cluster: fixture, user: test}\n')
    (home / '.zsh_history').write_text(': 1700000000:0;echo first-suggestion\n')
    (home / '.zshrc').write_text(r'''
zmodload zsh/zprof
function "$REAL_STARSHIP" "$HOME/bin/starship" {
    print -r -- "$@" >> "$HOME/calls"
    command "$REAL_STARSHIP" "$@"
}
source "$HOME/.dotfiles/tools/zsh/.zshrc"
functions[_original_cursor]=$functions[_cursor_shape]
_cursor_shape() {
    _original_cursor
    [[ $WIDGET == *line-init* ]] && print -rn -- $'\e]999;line\a'
    return 0
}
if [[ -z $ZSH_NO_DEFER ]]; then
    functions[_test_defer]=$functions[_defer_run]
    _defer_run() { _test_defer "$@"; print -rn -- $'\e]999;ready\a' }
fi
_snapshot() {
    { zle -lL; bindkey -M viins; bindkey -M viins '?'; bindkey -M vicmd; print -rl -- $precmd_functions } > "$HOME/widgets-$1"
    zprof > "$HOME/profile-$1"
}
''')


def exercise(home, immediate):
    env = dict(HOME=str(home), ZDOTDIR=str(home), TMPDIR=str(home), TERM='xterm-256color',
               LANG='en_US.UTF-8', PATH=f'{home}/bin:/usr/bin:/bin', DP_WARM_AFTER='0', DP_TERM_BG='dark',
               KUBECONFIG=str(home / 'kube'), STARSHIP_CONFIG=str(root / 'tools/starship/starship.toml'),
               REAL_STARSHIP=starship, ZSH_NO_DEFER='1' if immediate else '')
    pid, fd = pty.fork()
    if not pid:
        os.chdir(home)
        termios.tcsetwinsize(0, (32, 120))
        os.execve(zsh, [zsh, '-dil'], env)

    def until(marker=b'\x1b]999;line\x07', keys=b''):
        if keys:
            os.write(fd, keys)
        data = b''
        deadline = time.monotonic() + 10
        while marker not in data:
            assert select.select([fd], [], [], max(0, deadline - time.monotonic()))[0], (marker, data[-1500:])
            chunk = os.read(fd, 65536)
            assert chunk, data
            data += chunk
        return data

    try:
        first = until() if immediate else until(b'\x1b]999;ready\x07')
        mark = b'\x1b]133;A\x1b\\'
        red = b'\x1b[1;38;2;220;50;47m'
        assert mark in first and red + '☸ test-prod'.encode() in first, first
        until(b'first-suggestion', b'echo ')
        until(keys=b'\x15true\r')
        until(keys=b'_snapshot before\r')
        until(b'\x1b[2 q', b'\x1b')
        until(b'\x1b[6 q', b'i')
        paired = until(keys=b'echo "pair\r')
        assert b'"pair"' in paired and b'\x1b[32mecho' in paired, paired
        second = until(keys=b'echo \x16"multi\r')
        assert b'dquote>' in second and b'^C cancel' in second, second
        until(keys=b'line\x16"\r')
        failure = until(keys=b'false\r')
        success = until(keys=b'true\r')
        assert failure.count(mark) >= 2 and success.count(mark) >= 2, (failure, success)
        assert red + b'1\x1b[0m' in failure and red + b'1\x1b[0m' not in success
        assert mark + b'\x1b[31m' in success
        for key in [b'\x12', b'\x1b[A']:
            until(b'Atuin v', key)
            until(b'\x1b[?1004l', b'\x1b')
        assert b'\n./kube\r\n' in until(keys=b'echo ./ku\t\r')
        times = []
        for _ in range(6):
            start = time.monotonic()
            assert b'\x1b]7501;id=location:' in until(keys=b'\r')
            times.append((time.monotonic() - start) * 1000)
        until(keys=b'_snapshot after\r')
        widgets = (home / 'widgets-before').read_text()
        after = (home / 'widgets-after').read_text()
        assert widgets == after, set(widgets.splitlines()) ^ set(after.splitlines())
        for expected in ['"^R" atuin-search-viins', 'atuin-up-search-viins', '"k" up-line-or-history',
                         '"/" vi-history-search-backward', '"?" self-insert', 'autopair', 'autosuggest',
                         'zle -N atuin-search _atuin_search']:
            assert expected in widgets, expected
        assert '_zsh_autosuggest_start' not in widgets
        for stage in ['before', 'after']:
            profile = (home / f'profile-{stage}').read_text()
            assert re.search(r'^\s*\d+\)\s+1\s+.*\s_zsh_autosuggest_bind_widgets$', profile, re.M), profile[:1200]
        calls = (home / 'calls').read_text().splitlines()
        prompts = [line for line in calls if line.startswith('prompt ')]
        assert len(prompts) >= 10 and not any('--right' in line for line in prompts), calls
        assert any('--status=1 ' in line for line in prompts) and any('--status=0 ' in line for line in prompts)
        print(f'PASS: immediate={immediate}, {len(prompts)} prompt calls, 0 right, 1 bind, '
              f'{widgets.count("zle -")} widgets, empty Enter median {statistics.median(times[1:]):.2f} ms')
    finally:
        os.kill(pid, signal.SIGHUP)
        os.close(fd)
        os.waitpid(pid, 0)


for immediate in (False, True):
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp).resolve()
        setup(home)
        exercise(home, immediate)
