_activity_pipeline() {
    emulate -L zsh
    setopt pipefail
    local percent previous
    while true; do
        percent=$(command glab api --paginate "projects/:id/pipelines/$1/jobs?per_page=100" 2>/dev/null |
            jq -er 'if length == 0 then empty else
                (map(select(.status | IN("success", "failed", "canceled", "skipped"))) | length) * 100 / length | floor end' 2>/dev/null) || return 1
        if [[ $percent != $previous ]]; then
            printf '\033]7501;id=ci:app=glab:state=working:progress=%s\007' "$percent" >&2
            previous=$percent
        fi
        sleep 10 || return 1
    done
}

activity() {
    emulate -L zsh
    (( $# )) || { print -u2 'Usage: activity command [args...]'; return 2; }
    if [[ ! -t 2 || $TERM == dumb ]]; then
        "$@"
        return $?
    fi
    local app=shell state=done monitor key=command
    local -i rc=0
    case ${1:t} in
        opencode|terraform|nix|nomad|sops|docker|orb|devpod|limactl|tailscale|curl|ssh|\
        scp|rsync|git|gh|glab|nvim|go|python|node|brew|uv|psql|\
        sqlite3|btop|top|zsh|bash|yazi|bat|tmux|atuin|fzf|jq|direnv|lima|python3|npm|npx) app=${1:t} ;;
        ansible-playbook)
            app=ansible
            local -x ANSIBLE_CALLBACK_PLUGINS="$DOTFILES_DIR/tools/ansible/callback_plugins:${ANSIBLE_CALLBACK_PLUGINS:-$HOME/.ansible/plugins/callback:/usr/share/ansible/plugins/callback}"
            local -x ANSIBLE_CALLBACKS_ENABLED="${ANSIBLE_CALLBACKS_ENABLED:+$ANSIBLE_CALLBACKS_ENABLED,}terminal_activity"
            ;;
    esac
    case "$app $2" in
        'docker build'|'docker buildx') [[ $2 == build || $3 == build ]] && key=build ;;
        'glab ci'|'gh run'|'gh workflow') key=ci ;;
    esac
    printf '\033]7501;id=%s:app=%s:state=working\007' "$key" "$app" >&2
    {
        if [[ $# == 6 && $1 == glab && $2 == ci && $3 == status && $4 == --wait && $5 == --pipeline-id && $6 == <-> ]] && (( $+commands[jq] )); then
            _activity_pipeline "$6" &
            monitor=$!
        fi
        "$@" || rc=$?
    } always {
        if [[ -n $monitor ]]; then
            kill "$monitor" 2>/dev/null
            wait "$monitor" 2>/dev/null || :
        fi
        if (( TRY_BLOCK_INTERRUPT || rc == 130 || rc == 143 )); then
            state=clear
        elif [[ $app == terraform && $rc == 2 && $2 == plan && ${@[(I)-detailed-exitcode]} != 0 ]]; then
            state=done
        elif (( rc )); then
            state=error
        fi
        printf '\033]7501;id=%s:app=%s:state=%s\007' "$key" "$app" "$state" >&2
    }
    return $rc
}
