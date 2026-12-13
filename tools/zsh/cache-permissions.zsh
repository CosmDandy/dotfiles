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
)
