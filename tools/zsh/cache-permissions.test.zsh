#!/usr/bin/env zsh
set -eu
zmodload zsh/stat zsh/datetime
root=${0:A:h}
zsh=${TEST_ZSH:-$commands[zsh]}
version=$("$zsh" -fc 'print -r -- $ZSH_VERSION')
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp/home XDG_CACHE_HOME=$tmp/home/.cache
cache=$XDG_CACHE_HOME/zsh
mkdir -p "$HOME" "$tmp/bin" "$HOME/.local/share/zinit/zinit.git"
for cmd in mkdir chmod rm mv infocmp grep touch; do ln -s "$commands[$cmd]" "$tmp/bin/$cmd"; done
printf '%s\n' '#!/bin/sh' 'echo "#compdef gh"' > "$tmp/bin/gh"
chmod +x "$tmp/bin/gh"

mode() { local -a m; zstat -A m +mode -- "$1"; printf '%o' $(( m[1] & 8#777 )); }
activate() { "$zsh" -f "$root/cache-permissions.zsh"; }
startup() {
    env -i HOME="$HOME" ZDOTDIR="${test_dotdir:-$HOME}" XDG_CACHE_HOME="$XDG_CACHE_HOME" TERM=dumb PATH="$tmp/bin" "$zsh" -fc '
        umask 000
        source "$1" || exit 1
        [[ $fpath[1] == "$XDG_CACHE_HOME/zsh/completions" ]] || exit 1
        fpath=( "$fpath[1]" ${^fpath}/compinit(N-.:h) )
        expected=$2 scenario=$3 branch=none
        if [[ $scenario == audit || $scenario == accept ]]; then
            fpath+=("$ZDOTDIR/insecure")
            read() {
                if [[ $1 == -q ]]; then prompted=yes; [[ $scenario == accept ]]; return; fi
                builtin read "$@"
            }
        fi
        autoload -Uz +X compinit || exit 1
        functions[real_compinit]=$functions[compinit]
        compinit() {
            branch=$1
            [[ $scenario != fail ]] || return 42
            [[ $scenario != interrupt ]] || return 130
            real_compinit "$@" || return $?
            case $scenario in
                replace) mv -f "$ZDOTDIR/replacement" "$2" ;;
                unsafe) chmod 666 "$2" ;;
            esac
        }
        _compinit_run
        rc=$?
        [[ $(umask) == 000 && ! -v _comp_fresh ]] || exit 1
        [[ -z $expected || $branch == $expected ]] || exit 1
        case $scenario in
            fail) [[ $rc == 42 ]] ;;
            interrupt) [[ $rc == 130 ]] ;;
            audit) [[ $rc == 1 && $prompted == yes ]] ;;
            accept) [[ $rc == 0 && $prompted == yes && $_comp_secure == yes ]] ;;
            reject) [[ $rc == 1 && $branch == none ]] ;;
            *)
                [[ $rc == 0 && -n ${_comps[gh]} ]] || exit 1
                [[ $scenario != new || ${_comps[glab]} == _glab ]] || exit 1
                if [[ $scenario == snapshot ]]; then
                    for key in ${(ok)_comps}; do print -r -- "$key=${_comps[$key]}"; done
                fi ;;
        esac
    ' zsh "$root/.zshrc" "${1:-}" "${2:-}"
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
test_dotdir=$tmp/dotdir
dump=$test_dotdir/.zcompdump-$version
mkdir "$test_dotdir" "$test_dotdir/insecure"
chmod 777 "$test_dotdir/insecure"
startup -d snapshot > "$tmp/original"
age() { touch -t "$(strftime %Y%m%d%H%M $(( EPOCHSECONDS - 172800 )))" "$dump"; }
stale() { local -a old=("$dump"(N.mh+24)); (( $#old == 1 )); }
age
stale
zstat -A original_inode +inode -- "$dump"
startup -d snapshot > "$tmp/full"
startup -C snapshot > "$tmp/fast"
cmp "$tmp/original" "$tmp/full"
cmp "$tmp/full" "$tmp/fast"
zstat -A verified_inode +inode -- "$dump"
[[ $verified_inode == $original_inode && $(mode "$dump") == 600 ]]
print "PASS: unchanged dump, $(wc -l < "$tmp/full") associations"
printf '%s\n' '#!/bin/sh' 'echo "#compdef glab"' > "$tmp/bin/glab"
chmod +x "$tmp/bin/glab"
startup -d new
startup -C new
age
startup -d fail
stale
startup -d interrupt
stale
startup -d audit 2> "$tmp/audit"
stale
startup -d accept
stale
print '#compdef added' > "$cache/completions/_added"
startup -d accept
startup -d accept
rm "$cache/completions/_added"
startup -d snapshot > "$tmp/recovered"
startup -C snapshot > "$tmp/warm"
cmp "$tmp/recovered" "$tmp/warm"
age
stale
cp -p "$dump" "$test_dotdir/replacement"
startup -d replace
stale
startup -d unsafe
stale
startup none reject
stale
chmod 620 "$dump"
startup none reject
stale
chmod 600 "$dump"
ln "$dump" "$test_dotdir/hardlink"
startup none reject
stale
rm "$test_dotdir/hardlink"
mv "$dump" "$test_dotdir/target"
ln -s "$test_dotdir/target" "$dump"
startup none reject
rm "$dump"
mv "$test_dotdir/target" "$dump"
stale
if (( EUID == 0 )); then
    chown 65534 "$dump"
    startup none reject
    stale
    chown 0 "$dump"
fi
startup '' snapshot > "$tmp/one" & first=$!
startup '' snapshot > "$tmp/two" & second=$!
wait "$first"
wait "$second"
startup -C snapshot > "$tmp/after"
cmp "$tmp/one" "$tmp/after"
cmp "$tmp/two" "$tmp/after"
print 'PASS: aged dump, associations, new completion, failure, accepted and declined warnings, replacement, permissions, symlink and concurrent launches'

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
