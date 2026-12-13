#!/usr/bin/env zsh
set -eu
zmodload zsh/stat
root=${0:A:h}
zsh=${TEST_ZSH:-$commands[zsh]}
version=$("$zsh" -fc 'print -r -- $ZSH_VERSION')
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp/home XDG_CACHE_HOME=$tmp/home/.cache
cache=$XDG_CACHE_HOME/zsh
mkdir -p "$HOME" "$tmp/bin" "$HOME/.local/share/zinit/zinit.git"
for cmd in mkdir chmod rm mv infocmp grep; do ln -s "$commands[$cmd]" "$tmp/bin/$cmd"; done
printf '%s\n' '#!/bin/sh' 'echo "#compdef gh"' > "$tmp/bin/gh"
chmod +x "$tmp/bin/gh"

mode() { local -a m; zstat -A m +mode -- "$1"; printf '%o' $(( m[1] & 8#777 )); }
activate() { "$zsh" -f "$root/cache-permissions.zsh"; }
startup() {
    env -i HOME="$HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" TERM=dumb PATH="$tmp/bin" "$zsh" -fc '
        umask 000
        source "$1" || exit 1
        [[ $fpath[1] == "$XDG_CACHE_HOME/zsh/completions" ]] || exit 1
        fpath=( "$fpath[1]" ${^fpath}/compinit(N-.:h) )
        _compinit_run || exit 1
        [[ $(umask) == 000 && -n ${_comps[gh]} ]]
    ' zsh "$root/.zshrc"
}
refuses() {
    local output
    if output=$(activate 2>&1); then print -u2 "unexpected success: $1"; return 1; fi
    [[ $output == *"$1"* ]]
}

startup
[[ $(mode "$cache") == 700 && $(mode "$cache/completions") == 700 ]]
[[ $(mode "$cache/completions/_gh") == 600 && $(mode "$HOME/.zcompdump-$version") == 600 ]]
print stale > "$cache/completions/_gh"
print keep > "$cache/completions/_docker"
print sibling > "$XDG_CACHE_HOME/unrelated"
chmod 644 "$cache/completions/_docker"
chmod 777 "$XDG_CACHE_HOME" "$cache" "$cache/completions"
chmod 666 "$cache/completions/_gh" "$XDG_CACHE_HOME/unrelated"
autoload -Uz compaudit
if compaudit "$cache/completions" >/dev/null 2>&1; then exit 1; fi
activate
compaudit "$cache/completions"
[[ ! -e $cache/completions/_gh && $(< "$cache/completions/_docker") == keep ]]
[[ $(mode "$XDG_CACHE_HOME/unrelated") == 666 ]]
startup
[[ $(< "$cache/completions/_gh") == '#compdef gh' && $(mode "$cache/completions/_gh") == 600 ]]
for cmd in chmod mkdir rm; do
    rm "$tmp/bin/$cmd"
    printf '%s\n' '#!/bin/sh' 'exit 85' > "$tmp/bin/$cmd"
    chmod +x "$tmp/bin/$cmd"
done
PATH="$tmp/bin" activate

outside=$tmp/outside
mkdir "$outside"
print untouched > "$outside/sentinel"
chmod 666 "$outside/sentinel"
ln -s "$outside/sentinel" "$cache/completions/_devpod"
refuses "$cache/completions/_devpod"
[[ $(mode "$outside/sentinel") == 666 && $(< "$outside/sentinel") == untouched ]]
rm "$cache/completions/_devpod"
mv "$cache/completions" "$cache/saved"
ln -s "$outside" "$cache/completions"
refuses "$cache/completions"
rm "$cache/completions"
mv "$cache" "$tmp/saved"
ln -s "$outside" "$cache"
refuses "$cache"
[[ ! -e $outside/completions ]]
XDG_CACHE_HOME=$tmp/redirect; ln -s "$outside" "$XDG_CACHE_HOME"
refuses "$XDG_CACHE_HOME"
(export XDG_CACHE_HOME=$XDG_CACHE_HOME/; refuses "$tmp/redirect")
[[ ! -e $outside/zsh ]]
if (( EUID == 0 )); then
    export XDG_CACHE_HOME=$tmp/foreign
    mkdir "$XDG_CACHE_HOME"
    chown 65534 "$XDG_CACHE_HOME"
    refuses "$XDG_CACHE_HOME"
    [[ ! -e $XDG_CACHE_HOME/zsh ]]
fi
print 'PASS: fresh shell, compaudit, repair, regeneration, idempotence and unsafe paths'
