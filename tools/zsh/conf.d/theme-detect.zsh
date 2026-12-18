_term_bg_probe() {
    emulate -L zsh
    local old c resp='' LC_ALL=C
    local shortest=$'\e]11;rgb:ff/ff/ff\a'
    zmodload zsh/zselect zsh/system || return 2
    setopt localtraps
    trap 'interrupted=1; return 130' INT
    old=$(stty -g 2>/dev/null) || return 2
    {
        stty -echo -icanon min 1 time 0 || return 2
        zselect -t 0 0 && return 2
        print -rn -- $'\e]11;?\e\\'
        zselect -t 60 0 || return 2
        stty min ${#shortest} || return 2
        zselect -t 20 0 || return 2
        stty min 1 || return 2
        while (( ${#resp} < 32 )); do
            sysread -s 1 -t 0.2 c || return 2
            resp+=$c
            [[ $c == $'\a' || $resp == *$'\e\\' ]] && break
        done
    } always {
        stty "$old"
    }
    _TERM_BG_LAST_RESP=$resp
    [[ -n $TERM_BG_DEBUG ]] && print -u2 "term-bg: TMUX=${TMUX:+yes} raw=[${(V)resp}]"
    local channel='([[:xdigit:]]{2})[[:xdigit:]]{0,2}'
    local pattern=$'^\e]11;rgb:'"$channel/$channel/$channel"$'(\a|\e\\\\)$'
    [[ $resp =~ $pattern ]] || return 2
    local -i r=16#$match[1] g=16#$match[2] b=16#$match[3]
    (( (r*299 + g*587 + b*114)/1000 > 128 ))
}

_term_is_light() {
    emulate -L zsh
    _TERM_BG_LAST_RESP=''
    case $DP_TERM_BG in
        light) return 0 ;;
        dark) return 1 ;;
    esac
    [[ -t 0 && -t 1 && /dev/fd/0 -ef $TTY && /dev/fd/1 -ef $TTY ]] || return 2
    local key="$TTY:$TMUX:$TMUX_PANE"
    if [[ $_term_bg_key == $key ]] && (( SECONDS < _term_bg_until )); then
        return $_term_bg_result
    fi
    local -i result=0 interrupted=0
    _term_bg_probe || result=$?
    (( interrupted )) && return 130
    (( result <= 2 )) || return $result
    typeset -g _term_bg_key=$key _term_bg_result=$result
    typeset -g _term_bg_until=$(( SECONDS + (result == 2 ? 5 : 60) ))
    return $result
}

_app_theme() {
    case $1 in
        light|dark) REPLY=$1; return ;;
    esac
    local -i result=0
    _term_is_light || result=$?
    case $result in
        0) REPLY=light ;;
        1) REPLY=dark ;;
        2)
            if [[ $OSTYPE == darwin* ]] && ! defaults read -g AppleInterfaceStyle &>/dev/null; then
                REPLY=light
            else
                REPLY=dark
            fi ;;
        *) return $result ;;
    esac
}

term-theme() {
    emulate -L zsh
    local REPLY
    unset _term_bg_key
    case $1 in
        light|dark)
            export DP_TERM_BG=$1
            if (( $+functions[_zsh_cache_write] )); then
                _zsh_cache_write "${XDG_CACHE_HOME:-$HOME/.cache}/zsh/term-bg" print -r -- "$DP_TERM_BG" 2>/dev/null
            fi ;;
        '')
            DP_TERM_BG='' _app_theme || return $?
            export DP_TERM_BG=$REPLY ;;
        *) print -u2 "term-theme: light | dark | (пусто — спросить терминал)"; return 1 ;;
    esac
    (( $+functions[_fzf_theme_apply] )) && _fzf_theme_apply
    print -r -- "theme: $DP_TERM_BG"
}
