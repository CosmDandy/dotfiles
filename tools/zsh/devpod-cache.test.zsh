#!/usr/bin/env zsh
set -eu
zmodload zsh/datetime zsh/stat
root=${0:A:h:h}
shell=$commands[zsh]
tmp=$(mktemp -d)
tmp=${tmp:A}
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp/home ZDOTDIR=$tmp/home XDG_CACHE_HOME=$tmp/home/.cache DP_WARM_AFTER=0
export USER=test DOTFILES_DIR=$HOME/.dotfiles
cache=$XDG_CACHE_HOME/zsh
tools=$DOTFILES_DIR/tools
file=$tools/zsh/conf.d/devpod.zsh
loader=$root/zsh/cache-permissions.zsh
mkdir -p "$file:h" "$tools/devpod" "$tmp/bin"
cp "$root/zsh/conf.d/devpod.zsh" "$file"
cp "$root/devpod/secret-policy.zsh" "$tools/devpod/"
for cmd in mkdir rmdir sleep; do ln -s "$commands[$cmd]" "$tmp/bin/$cmd"; done
activate() { "$shell" -f "$loader"; }
probe() {
    env -i HOME="$HOME" USER=test ZDOTDIR="$HOME" PATH="$tmp/bin" DP_WARM_AFTER="${2:-0}" "$shell" -fic '
        source "$1" || exit 1
        _zsh_devpod_tools=/wrong
        if [[ $3 == direct ]]; then source "$2"; else _zsh_load_devpod "$2"; fi || exit 1
        set -eu
        [[ $_DP_AUTO_FILE == $HOME/.dotfiles/tools/devpod/auto-secrets ]]
        (( $+functions[dp] && $+functions[ds] && $+functions[_dp_secret_entry] ))
        if [[ $3 == hit ]]; then
            [[ $functions_source[dp] == $HOME/.cache/zsh/devpod-*/devpod.zsh ]]
        else
            [[ $functions_source[dp] == $2 ]]
        fi
        typeset -f dp ds ${(ok)functions[(I)_dp_*]}
        typeset -p DP_SECRETS _DP_AUTO_FILE
        alias dpd
    ' zsh "$loader" "$file" "$1"
}
check() {
    probe "$1" > "$tmp/result" 2> "$tmp/errors" || { print -u2 -r -- "failed $1: $(< $tmp/errors)"; return 1; }
    [[ ! -s $tmp/errors ]]
    cmp "$tmp/direct" "$tmp/result"
}
probe direct > "$tmp/direct"
check miss
empty=( "$cache"/devpod-*(N) )
(( $#empty == 0 ))
activate
check hit
dirs=( "$cache"/devpod-*(/) )
(( $#dirs == 1 ))
dir=$dirs[1]
zwc=$dir/devpod.zsh.zwc
zstat -A inode +inode "$zwc"
activate
zstat -A now +inode "$zwc"
[[ $inode == $now && ! -e $XDG_CACHE_HOME/devpod ]]
print 'PASS: standalone and compiled definitions, policy, disabled warming and idempotent activation'

source "$loader"
(
    _zsh_devpod_cache() { REPLY=$tmp/vanished; }
    _zsh_load_devpod "$file" 2>/dev/null
    [[ $functions_source[dp] == $file ]]
    print 'return 127' > "$tmp/vanished"
    if _zsh_load_devpod "$file"; then exit 1; else [[ $? == 127 ]]; fi
)
if [[ ${1-} == bench ]]; then
    typeset -a raw cached
    for i in {1..33}; do
        ops=(source _zsh_load_devpod)
        (( i % 2 )) || ops=(_zsh_load_devpod source)
        for op in $ops; do
            start=$EPOCHREALTIME
            "$op" "$file"
            elapsed=$(( (EPOCHREALTIME - start) * 1000 ))
            (( i > 2 )) || continue
            if [[ $op == source ]]; then raw+=($elapsed); else cached+=($elapsed); fi
        done
    done
    raw=(${(on)raw}); cached=(${(on)cached})
    printf '31 alternating pairs median/p95 ms: source %.3f/%.3f cache %.3f/%.3f\n' $raw[16] $raw[30] $cached[16] $cached[30]
fi

mv "$dir" "$dir-other-version"
check miss
mv "$dir-other-version" "$dir"
chmod 755 "$dir"
check miss
chmod 700 "$dir"
for p in "$zwc" "$dir/stamp" "$dir"; do
    mv "$p" "$tmp/target"
    ln -s "$tmp/target" "$p"
    check miss
    activate
    [[ -L $p ]]
    rm "$p"
    mv "$tmp/target" "$p"
done
print 'print unsafe > "$HOME/executed"' > "$dir/devpod.zsh"
check miss
[[ ! -e $HOME/executed ]]
rm "$dir/devpod.zsh"
ln "$dir/stamp" "$tmp/link"
check miss
rm "$tmp/link"
mv "$XDG_CACHE_HOME" "$tmp/real-cache"
ln -s "$tmp/real-cache" "$XDG_CACHE_HOME"
if activate 2>/dev/null; then exit 1; fi
rm "$XDG_CACHE_HOME"
mv "$tmp/real-cache" "$XDG_CACHE_HOME"
chmod 666 "$zwc"
check miss
print 'invalid' >| "$zwc"
chmod 400 "$zwc"
check miss
ln -s "$tmp/bin" "$dir/.build"
activate
[[ -L $dir/.build && -L $tmp/bin/mkdir ]]
rm "$dir/.build"
activate
check hit
print 'PASS: wrong version, unsafe permissions, symlinks, text shadow and corrupt artifact'

print 'typeset -g POLICY_UPDATED=yes' >> "$tools/devpod/secret-policy.zsh"
_zsh_load_devpod "$file"
[[ $POLICY_UPDATED == yes && $functions_source[dp] == $dir/devpod.zsh ]]
cp -p "$file" "$tmp/original"
text=$(< "$file")
print -r -- "${text/dpd=/dpx=}" >| "$file"
touch -r "$tmp/original" "$file"
[[ $(wc -c < "$file") == $(wc -c < "$tmp/original") ]]
_zsh_load_devpod "$file"
[[ $functions_source[dp] == $file && -n $aliases[dpx] ]]
_zsh_devpod_id "$file"
mv "$dir" "$cache/devpod-$ZSH_VERSION-$REPLY"
_zsh_load_devpod "$file"
[[ $functions_source[dp] == $file ]]
print 'PASS: live policy, same-size restored-mtime change and replay under new source key'

marker='_dp_snapshot_refresh() {'
mock='_dp_snapshot_refresh() { print refresh >> "$HOME/refresh"; sleep 0.3; print fresh > "$DP_SNAPSHOT"; return 0'
print -r -- "${text/$marker/$mock}" >| "$file"
[[ $(< "$file") == *"$mock"* ]]
activate & first=$!
activate & second=$!
wait $first
wait $second
probe hit 120 > "$tmp/a" 2> "$tmp/a.err" & first=$!
probe hit 120 > "$tmp/b" 2> "$tmp/b.err" & second=$!
wait $first || { print -u2 -r -- "$(< $tmp/a.err)"; exit 1; }
wait $second || { print -u2 -r -- "$(< $tmp/b.err)"; exit 1; }
cmp "$tmp/a" "$tmp/b"
[[ ! -s $tmp/a.err && ! -s $tmp/b.err ]]
for i in {1..100}; do
    [[ -s $HOME/refresh && ! -d $XDG_CACHE_HOME/devpod/warm.lock ]] && break
    sleep 0.02
done
[[ $(< "$HOME/refresh") == refresh && ! -d $XDG_CACHE_HOME/devpod/warm.lock ]]
probe hit 120 > /dev/null
[[ $(< "$HOME/refresh") == refresh ]]
touch -t 200001010000 "$XDG_CACHE_HOME/devpod/snapshot.tsv"
mkdir "$XDG_CACHE_HOME/devpod/warm.lock"
probe hit 120 > /dev/null
[[ $(< "$HOME/refresh") == refresh ]]
rmdir "$XDG_CACHE_HOME/devpod/warm.lock"
probe hit 120 > /dev/null
for i in {1..100}; do
    [[ ! -d $XDG_CACHE_HOME/devpod/warm.lock ]] && break
    sleep 0.02
done
[[ $(< "$HOME/refresh") == $'refresh\nrefresh' && ! -d $XDG_CACHE_HOME/devpod/warm.lock ]]
print 'PASS: concurrent activation, interactive startup, single mocked refresh, fresh and stale snapshot, held lock'
