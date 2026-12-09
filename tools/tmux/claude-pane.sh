#!/bin/sh
# Moves the pane already running Claude Code between its own session window and a split
# beside nvim. The session is NOT restarted — the same pane moves, and the ws connection to
# claudecode.nvim holds through ~/.claude/ide/<pid>.lock, which does not depend on where
# the pane sits.
#
#   claude-pane.sh <toggle|focus|focus_toggle|show|hide|find> [origin-pane]
#
# origin is the pane whose WINDOW we work relative to (the active one by default).
# NOTE: nvim passes $TMUX_PANE explicitly, because there the active pane may already be the
# claude pane itself.
#
# Entry points: prefix+j in .tmux.conf and the tmux provider in claudecode.lua.

set -eu

action=${1:-toggle}
origin=${2:-$(tmux display-message -p '#{pane_id}')}
size=${CLAUDE_PANE_SIZE:-40%}

# NOTE: Match Claude's argv on each pane's tty: `pane_current_command` varies by launcher. Match
# the executable name so `claude-pane.sh` cannot match itself.
find_claude_pane() {
    session=$(tmux display-message -p -t "$origin" '#{session_name}')
    tmux list-panes -s -t "$session" -F '#{pane_id} #{pane_tty}' |
        while read -r id tty; do
            if ps -t "${tty#/dev/}" -o args= 2>/dev/null |
                grep -qE '(^|/)claude([[:space:]]|$)'; then
                printf '%s\n' "$id"
                break
            fi
        done
}

claude=$(find_claude_pane)
if [ -z "$claude" ]; then
    [ "$action" = "find" ] || tmux display-message "claude: нет запущенной сессии в этом окне tmux"
    exit 1
fi

origin_window=$(tmux display-message -p -t "$origin" '#{window_id}')
claude_window=$(tmux display-message -p -t "$claude" '#{window_id}')

show() {
    [ "$claude_window" = "$origin_window" ] && return 0
    tmux join-pane -d -h -l "$size" -s "$claude" -t "$origin"
}

# NOTE: Break Claude out immediately after the origin window; `-d` leaves focus in place.
hide() {
    [ "$claude_window" = "$origin_window" ] || return 0
    if [ "$(tmux display-message -p -t "$origin_window" '#{window_panes}')" -lt 2 ]; then
        tmux display-message "claude: пейн один в окне, отделять нечего"
        return 0
    fi
    tmux break-pane -d -a -s "$claude" -t "$origin_window"
}

case "$action" in
find)
    printf '%s\n' "$claude"
    ;;
show)
    show
    ;;
hide)
    hide
    ;;
toggle)
    if [ "$claude_window" = "$origin_window" ]; then hide; else show; fi
    ;;
focus)
    show
    tmux select-pane -t "$claude"
    ;;
# `ClaudeCodeFocus` hides Claude if it already has focus; otherwise it focuses Claude. Check
# focus in the origin window, not the client's implicit target.
focus_toggle)
    if [ "$claude" = "$(tmux display-message -p -t "$origin_window" '#{pane_id}')" ]; then
        hide
    else
        show
        tmux select-pane -t "$claude"
    fi
    ;;
*)
    echo "usage: ${0##*/} <toggle|focus|focus_toggle|show|hide|find> [origin-pane]" >&2
    exit 2
    ;;
esac
