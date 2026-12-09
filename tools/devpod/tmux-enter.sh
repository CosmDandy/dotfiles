#!/bin/sh
# Shared workspace template for `tn` and `ds`. Keep it POSIX sh because `ds` runs it inside the
# container.
#
# Usage: tmux-enter.sh <session-name> [dir] [agent]
#   agent: claude | pi — defaults to $WORKSPACE_AGENT, then pi.
# `ds` passes the agent explicitly rather than relying on SSH environment forwarding.

name=${1:-dev}
dir=${2:-}
agent=${3:-${WORKSPACE_AGENT:-pi}}

case $agent in
  claude | pi) ;;
  *)
    echo "tmux-enter: unknown agent '$agent' (claude, pi)" >&2
    exit 2
    ;;
esac

# Fall back when terminfo lacks the caller's `TERM`; noninteractive entry does not run the usual
# shell fix.
if ! infocmp "$TERM" >/dev/null 2>&1; then
  TERM=xterm-256color
  export TERM
fi

if ! command -v tmux >/dev/null 2>&1; then
  # Not a failure worth refusing over: the point of the flag is tmux when there
  # is tmux, and a plain shell is a perfectly good container to work in.
  echo "tmux-enter: no tmux in this container — plain shell" >&2
  exec "${SHELL:-/bin/sh}" -l
fi

enter() {
  if [ -n "$TMUX" ]; then
    tmux switch-client -t "$name"
    exec tmux refresh-client -S
  fi
  exec tmux attach -t "$name"
}

tmux has-session -t "$name" 2>/dev/null && enter

# NOTE: new windows inherit the session's directory, so one cd covers all three.
if [ -n "$dir" ]; then
  cd "$dir" || exit 1
fi

tmux new-session -d -s "$name"
tmux new-window -t "$name:"
tmux new-window -t "$name:"

# Send startup keys only to newly created sessions; attaching must not type into existing panes.
if [ "$agent" = claude ]; then
  # NOTE: Mark before starting Neovim, then wait for a newer IDE lock so stale locks do not
  # count. Start Claude after about three seconds even if no lock appears.
  marker=$(mktemp)
  tmux send-keys -t "$name:1" 'nvim' C-m
  tmux send-keys -t "$name:2" "i=0; while [ \$i -lt 10 ] && [ -z \"\$(find \"\$HOME/.claude/ide\" -maxdepth 1 -name '*.lock' -newer '$marker' 2>/dev/null)\" ]; do sleep 0.3; i=\$((i+1)); done; rm -f '$marker'; cl" C-m
else
  tmux send-keys -t "$name:1" 'nvim' C-m
  tmux send-keys -t "$name:2" "$agent" C-m
fi

tmux select-window -t "$name:1"
enter
