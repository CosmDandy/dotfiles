#!/bin/sh
# Apply light or dark Solarized for a running session. Copy changed files so the theme watcher
# sees the update; leave identical files untouched.
case $1 in
  light|dark) theme=$1 ;;
  *) echo "usage: apply.sh light|dark" >&2; exit 2 ;;
esac
dir=$(cd "$(dirname "$0")" && pwd) || exit 1
src=$dir/solarized-$theme.json
dst=$HOME/.claude/themes/solarized.json
[ -r "$src" ] || exit 1
mkdir -p "$HOME/.claude/themes" || exit 1
cmp -s "$src" "$dst" 2>/dev/null || cp -f "$src" "$dst"
# Cache the background for new shells and their fzf theme.
cache=${XDG_CACHE_HOME:-$HOME/.cache}/zsh/term-bg
mkdir -p "$(dirname "$cache")" 2>/dev/null && printf '%s\n' "$theme" > "$cache"
exit 0
