#!/usr/bin/env bash
set -eu
src=$(cd "$(dirname "$0")" && pwd)
export HOME
HOME=$(mktemp -d)
trap 'rm -rf "$HOME"' EXIT
run() { bash "$src/install-resources.sh" "$@"; }
old=$HOME/old/tools/claude/custom
mkdir -p "$HOME/.claude/rules" "$old/skills/c-call"
touch "$HOME/.claude/rules/local.md" "$old/skills/c-call/SKILL.md"
ln -s "$old/skills" "$HOME/.claude/skills"
ln -s "$old/commands" "$HOME/.claude/commands"
run --check >/dev/null
[[ -L $HOME/.claude/skills && ! -d $HOME/.claude/agents ]]
run
run
run --verify
[[ -f $HOME/.claude/rules/local.md && ! -L $HOME/.claude/skills && ! -L $HOME/.claude/commands ]]
[[ -f $old/skills/c-call/SKILL.md && ! -e $HOME/.claude/skills/c-call ]]
printf 'changed' > "$HOME/.claude/agents/skeptic.md"
if run --verify; then exit 1; fi
run
run --verify
rm "$HOME/.claude/agents/skeptic.md"
ln -s "$old/private" "$HOME/.claude/agents/skeptic.md"
if run; then exit 1; fi
[[ ! -e $old/private ]]
