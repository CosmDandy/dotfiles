import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import statistics
import subprocess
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
    (home / '.git/refs/heads').mkdir(parents=True)
    (home / '.git/objects').mkdir()
    (home / '.git/HEAD').write_text('ref: refs/heads/prompt-fixture\n')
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
    _defer_run() {
        print -rn -- $'\e]999;waiting\a'
        zmodload zsh/zselect
        zselect -t 200 -r 0 || return 1
        _test_defer "$@"
        print -rn -- $'\e]999;ready\a'
    }
fi
_snapshot() {
    { zle -lL; bindkey -M viins; bindkey -M viins '?'; bindkey -M vicmd; print -rl -- $precmd_functions $preexec_functions "$PROMPT2" "$RPROMPT2" } > "$HOME/widgets-$1"
    zprof > "$HOME/profile-$1"
}
''')


def exercise(home, immediate, warm=False):
    env = dict(HOME=str(home), ZDOTDIR=str(home), TMPDIR=str(home), TERM='xterm-256color',
               LANG='en_US.UTF-8', PATH=f'{home}/bin:/usr/bin:/bin', DP_WARM_AFTER='0', DP_TERM_BG='dark',
               KUBECONFIG=str(home / 'kube'), STARSHIP_CONFIG=str(root / 'tools/starship/starship.toml'),
               REAL_STARSHIP=starship, ZSH_NO_DEFER='1' if immediate else '')
    cache = home / '.cache/zsh/init-starship.zsh'
    cache.parent.mkdir(parents=True, exist_ok=True)
    stamp = cache.with_suffix('.zsh.src')
    pending = cache.with_suffix('.zsh.new')
    pending.write_bytes(b'other shell')
    original = subprocess.check_output(['starship', 'init', 'zsh'], env=env, cwd=home)
    if warm:
        previous = cache.stat().st_mtime_ns
        (home / 'calls').unlink()
        with (home / '.zshrc').open('a') as rc:
            rc.write("defer 'PROMPT=late-$PROMPT'\n")
    else:
        cache.write_bytes(original)
        stamp.write_text(str(Path(starship).resolve()) + '\n')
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
        first = until() if immediate else until(b'\x1b]999;waiting\x07')
        if not immediate:
            first += until(b'\x1b]999;ready\x07', b'print early-input')
        initial = (home / 'calls').read_text().splitlines()
        assert len(initial) == (2 if warm else 1) and '--terminal-width=120' in initial[0], initial
        if warm:
            assert previous == cache.stat().st_mtime_ns
            assert b'late-' in until(keys=b'\r') or b'late-' in first
            print('PASS: warm cache reused, custom deferred prompt redrawn')
            return
        assert pending.read_bytes() == b'other shell'
        assert cache.read_bytes() == original[:original.rindex(b'PROMPT2=')]
        assert stamp.read_text().endswith(':prompt-v1:trimmed\n')
        assert b'prompt-fixture' in first, first
        mark = b'\x1b]133;A\x1b\\'
        red = b'\x1b[1;38;2;220;50;47m'
        assert mark in first and red + '☸ test-prod'.encode() in first, first
        if not immediate:
            assert b'\nearly-input\r\n' in until(keys=b'\r')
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
        continuation = original[original.rindex(b'PROMPT2='):]
        variants = [original + continuation, original + b'\n\n', b':\n' + original,
                    original.replace(b'--continuation', b'--continuation --extra'), original.rstrip()]
        for i, variant in enumerate(variants):
            (home / f'variant-{i}').write_bytes(variant)
        until(keys=b'for f in variant-*; do _starship_trim $f; done\r')
        for i, variant in enumerate(variants):
            assert (home / f'variant-{i}').read_bytes() == variant
        until(keys=b'_snapshot after\r')
        widgets = (home / 'widgets-before').read_text()
        after = (home / 'widgets-after').read_text()
        assert widgets == after, set(widgets.splitlines()) ^ set(after.splitlines())
        for expected in ['"^R" atuin-search-viins', 'atuin-up-search-viins', '"k" up-line-or-history',
                         '"/" vi-history-search-backward', '"?" self-insert', 'autopair', 'autosuggest',
                         'zle -N atuin-search _atuin_search', 'prompt_starship_precmd', 'prompt_starship_preexec',
                         '_prompt_restore', '%F{yellow}%_>%f ', '%F{8}^C cancel%f']:
            assert expected in widgets, expected
        assert '_zsh_autosuggest_start' not in widgets
        for stage in ['before', 'after']:
            profile = (home / f'profile-{stage}').read_text()
            assert re.search(r'^\s*\d+\)\s+1\s+.*\s_zsh_autosuggest_bind_widgets$', profile, re.M), profile[:1200]
        calls = (home / 'calls').read_text().splitlines()
        prompts = [line for line in calls if line.startswith('prompt ')]
        assert len(prompts) >= 10 and not any('--right' in line for line in prompts), calls
        assert any('--keymap=vicmd ' in line for line in prompts), prompts
        assert not any('--continuation' in line for line in prompts)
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
        if not immediate:
            exercise(home, immediate, warm=True)
