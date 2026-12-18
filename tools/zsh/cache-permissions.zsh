_zsh_cache_write() (
    umask 077
    local target=$1
    shift
    "$@" > "$target"
)

() (
    emulate -L zsh
    umask 077
    zmodload -F zsh/stat b:zstat || return 1
    local base=${XDG_CACHE_HOME:-$HOME/.cache} p
    base=${base:a}
    local -a mode
    for p in "$base" "$base/zsh" "$base/zsh/completions"; do
        if [[ -L $p || ( -e $p && ( ! -d $p || ! -O $p ) ) ]]; then
            print -u2 -r -- "zsh cache: refusing unsafe directory: $p"
            return 1
        fi
        [[ -d $p ]] || mkdir -p -- "$p" || return 1
        zstat -A mode +mode -- "$p" || return 1
        if (( mode[1] & 8#022 )); then
            if [[ $p == "$base" && $p != "$HOME/.cache" ]]; then
                print -u2 -r -- "zsh cache: refusing writable cache root: $p"
                return 1
            fi
            chmod -- go-w "$p" || return 1
        fi
    done
    for p in "$base/zsh"/{term-*,init-*.zsh*}(N) "$base/zsh/completions"/*(ND); do
        if [[ -L $p || ! -f $p || ! -O $p ]]; then
            print -u2 -r -- "zsh cache: refusing unsafe entry: $p"
            return 1
        fi
        zstat -A mode +mode -- "$p" || return 1
        if (( mode[1] & 8#022 )); then
            case ${p#$base/zsh/} in
                term-*|init-*.zsh|init-*.zsh.src|init-*.zsh.new|completions/(_kubectl|_helm|_talosctl|_k9s|_devpod|_docker|_gh|_glab|_atuin|_uv|_uvx|ansible-argcomplete.zsh)) rm -- "$p" || return 1 ;;
                *) print -u2 -r -- "zsh cache: refusing writable unmanaged entry: $p"; return 1 ;;
            esac
        fi
    done
    return 0
) || return 1

_zsh_devpod_id() {
    local -A info
    zstat -H info -F '%s.%N' -- "$1" || return 1
    [[ $info[ctime] == <->.<-> && $info[ctime] != *.000000000 ]] || return 1
    REPLY=$info[device]-$info[inode]-$info[size]-$info[mtime]-$info[ctime]
}

_zsh_devpod_cache() {
    emulate -L zsh
    zmodload -F zsh/stat b:zstat || return 1
    local base=${XDG_CACHE_HOME:-$HOME/.cache} p dir stamp tmp source_id text snapshot
    local -i size n
    local -a mode
    local -A entry
    [[ $base == /* && $base == ${base:a} && $base == ${base:A} && -f $1 ]] || return 1
    p=$base/zsh
    while [[ $p != / ]]; do
        zstat -L -H entry -- "$p" || return 1
        (( (entry[mode] & 8#170000) == 8#040000 && (entry[uid] == EUID || entry[uid] == 0) )) || return 1
        (( !(entry[mode] & 8#022) || (entry[uid] == 0 && (entry[mode] & 8#1000)) )) || return 1
        p=${p:h}
    done
    _zsh_devpod_id "$1" || return 1
    source_id=$REPLY
    zstat -H entry -- "$1" || return 1
    size=$entry[size]
    dir=$base/zsh/devpod-$ZSH_VERSION-$source_id
    if [[ $2 == build && ! -e $dir && ! -L $dir ]]; then
        mkdir -m 700 -- "$dir" || [[ -d $dir ]] || return 1
    fi
    [[ -d $dir && -O $dir && ! -L $dir ]] || return 1
    zstat -A mode +mode -- "$dir" || return 1
    (( (mode[1] & 8#777) == 8#700 )) || return 1
    [[ ! -e $dir/devpod.zsh && ! -L $dir/devpod.zsh ]] || return 1
    for p in "$dir/devpod.zsh.zwc" "$dir/stamp"; do
        [[ $2 == build && ! -e $p && ! -L $p ]] && continue
        zstat -L -H entry -- "$p" || return 1
        (( (entry[mode] & 8#170000) == 8#100000 && !(entry[mode] & 8#077) )) || return 1
        (( entry[uid] == EUID && entry[nlink] == 1 )) || return 1
        if [[ $2 == read && $p == "$dir/stamp" ]]; then
            (( entry[size] > size && entry[size] < size + 256 )) || return 1
        fi
    done
    if [[ $2 == build ]]; then
        tmp=$dir/.build
        mkdir -m 700 -- "$tmp" || return 1
        {
            cp -- "$1" "$tmp/devpod.zsh" || return 1
            zcompile -R "$tmp/devpod.zsh.zwc" "$tmp/devpod.zsh" || return 1
            _zsh_devpod_id "$1" && [[ $REPLY == $source_id ]] || return 1
            mv -f -- "$tmp/devpod.zsh.zwc" "$dir/devpod.zsh.zwc" || return 1
            _zsh_devpod_id "$dir/devpod.zsh.zwc" || return 1
            print -r -- "$REPLY" > "$tmp/stamp" || return 1
            command cat "$tmp/devpod.zsh" >> "$tmp/stamp" || return 1
            mv -f -- "$tmp/stamp" "$dir/stamp"
        } always {
            rm -rf -- "$tmp"
        }
        return
    fi
    _zsh_devpod_id "$dir/devpod.zsh.zwc" || return 1
    zmodload -F zsh/system b:sysread || return 1
    {
        IFS= read -r stamp && [[ $REPLY == $stamp ]] || return 1
        sysread -s $(( size + 1 )) -c n snapshot && (( n == size )) || return 1
    } < "$dir/stamp"
    sysread -s $(( size + 1 )) -c n text < "$1" && (( n == size )) || return 1
    [[ $text == "$snapshot" ]] && zcompile -t "$dir/devpod.zsh.zwc" devpod.zsh || return 1
    REPLY=$dir/devpod.zsh
}

_zsh_load_devpod() {
    local REPLY _zsh_devpod_tools=${1:A:h:h:h}
    if _zsh_devpod_cache "$1" read 2>/dev/null; then
        local cached=$REPLY
        source "$cached" && return 0
        local rc=$?
        (( rc == 127 )) && [[ ! -e $cached.zwc && ! -e $cached ]] || return $rc
    fi
    source "$1"
}

if [[ $ZSH_EVAL_CONTEXT == toplevel ]]; then
    () (
        umask 077
        local root=$HOME/.dotfiles REPLY
        [[ -d $root ]] || root=$HOME/dotfiles
        local file=$root/tools/zsh/conf.d/devpod.zsh
        [[ -f $file ]] || return 0
        _zsh_devpod_cache "$file" read || _zsh_devpod_cache "$file" build
    ) 2>/dev/null || true
fi
