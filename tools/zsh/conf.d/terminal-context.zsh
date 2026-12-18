if [[ -n $SSH_TTY && $TERM == tmux* && -z ${PI_PROGRAM_STATUS+x} ]]; then
    export PI_PROGRAM_STATUS=1
fi

_terminal_context() {
    local title
    title=$(printf %s "$3" | base64 | tr -d '\n')
    printf '\033]7501;id=%s:app=%s:state=idle:title=%s\007' "$1" "$2" "$title"
}

_terminal_location() {
    emulate -L zsh
    [[ -t 1 && $TERM != dumb ]] || return 0
    local name=${PWD:t} branch
    [[ $PWD == $HOME ]] && name='~'
    [[ -n $name ]] || name=/
    if (( $+commands[git] )); then
        branch=$(command git symbolic-ref -q --short HEAD 2>/dev/null || command git rev-parse --short HEAD 2>/dev/null)
        case $branch in
            ''|main|master) ;;
            *) name+=" · $branch" ;;
        esac
    fi
    [[ $ACTIVITY_ENV == prod ]] && name="PROD · $name"
    if [[ -n $_terminal_connected ]]; then
        printf '\033]7501;id=connection:app=ssh:state=idle\007\033]7501;id=connection:app=ssh:state=clear\007'
        unset _terminal_connected
    fi
    _terminal_context location shell "$name"
}

_terminal_connection() {
    emulate -L zsh
    [[ -t 1 && $TERM != dumb && $1 == 'ssh '* ]] || return 0
    local -a words hosts
    words=(${(z)1})
    hosts=("${(@s:,:)ACTIVITY_PROD_HOSTS}")
    local word host
    local -i skip=0
    for word in "${words[@]:1}"; do
        if (( skip )); then
            skip=0
        elif [[ $word == -[BbcDEeFIiJLlmOoPpQRSWw] ]]; then
            skip=1
        elif [[ $word == -* ]]; then
            [[ $word == -[46AaCfGgKkMNnqsTtVvXxYy]* || $word == -[BbcDEeFIiJLlmOoPpQRSWw]?* || $word == -- ]] || return 0
        else
            host=${${(Q)word}##*@}
            [[ -n $host && $host != *[^a-zA-Z0-9._:-]* ]] || return 0
            if [[ $ACTIVITY_ENV == prod || ${hosts[(Ie)$host]} != 0 ]]; then
                host="PROD · $host"
            fi
            typeset -g _terminal_connected=1
            _terminal_context connection ssh "$host"
            return 0
        fi
    done
}

autoload -Uz add-zsh-hook
add-zsh-hook precmd _terminal_location
add-zsh-hook preexec _terminal_connection
