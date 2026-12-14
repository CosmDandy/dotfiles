#!/usr/bin/env zsh
set -eu
root=${0:A:h:h:h}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp DOTFILES_DIR=$root XDG_CACHE_HOME=$tmp/cache XDG_STATE_HOME=$tmp/state DP_LOG=$tmp/events.tsv
mkdir -p "$HOME/.pi/agent"
ln -s "$root" "$HOME/dotfiles"
config=$HOME/.pi/agent/mcp.json
cp "$root/tools/pi/mcp.json" "$config"
source "$root/tools/zsh/conf.d/devpod.zsh"

rbw() {
  [[ $# == 2 && $1 == get && ( $2 == plan-token || $2 == knowledge-platform-token ) && $fixture != locked ]] || return 1
  print -r -- "$fixture"
}
_dp_ensure_running() { [[ $1 == plan-lab ]]; }
_dp_log() { return 0; }
_dp_exec() {
  [[ $1 == plan-lab && $2 != *$fixture* ]] || return 99
  if [[ $2 == 'sh -c '* ]]; then
    command sh -c "$2"
  elif [[ $OSTYPE == darwin* ]]; then
    local dest=${2##*\$HOME/}
    dest=$HOME/${dest%\"}
    mkdir -p "${dest:h}" && (umask 077; command cat > "$dest")
  else
    command sh -c "$2"
  fi
}

fixture=locked
if dp secrets plan-lab itsaplan >/dev/null 2>&1; then exit 1; fi
cmp "$root/tools/pi/mcp.json" "$config"
fixture=fixture-plan-key
output=$(dp secrets plan-lab itsaplan 2>&1)
[[ $output == *'plan-token delivered to plan-lab'* && $output == *'Pi MCP enabled'* && $output != *$fixture* ]]
jq -e --slurpfile defaults "$root/tools/pi/mcp.json" '. == ($defaults[0] | .mcpServers.itsaplan.enabled = true)' "$config" >/dev/null
token_file=$HOME/.config/itsaplan/token
[[ $(< "$token_file") == $fixture ]]
zmodload zsh/stat
zstat -A modes +mode "$token_file"
(( (modes[1] & 8#777) == 8#600 ))

for fixture in locked '' 'not a token'; do
  if dp secrets plan-lab itsaplan >/dev/null 2>&1; then exit 1; fi
  [[ $(< "$token_file") == fixture-plan-key ]]
done
fixture=rotated-fixture-key
output=$(dp secrets plan-lab itsaplan 2>&1)
[[ $output != *$fixture* && $(< "$token_file") == $fixture ]]

jq '.mcpServers.itsaplan.url = "https://example.invalid/mcp"' "$config" > "$tmp/custom"
cp "$tmp/custom" "$config"
fixture=new-fixture
if dp secrets plan-lab itsaplan >/dev/null 2>&1; then exit 1; fi
cmp "$tmp/custom" "$config"
[[ $(< "$token_file") == rotated-fixture-key ]]
fixture=rotated-fixture-key
output=$(dp secrets plan-lab knowledge 2>&1)
knowledge=$HOME/.config/knowledge-platform/token
[[ $output == *'knowledge-platform-token delivered to plan-lab'* && $output != *$fixture* && $(< "$knowledge") == $fixture ]]
zstat -A modes +mode "$knowledge"
(( (modes[1] & 8#777) == 8#600 ))
for fixture in locked '' 'not a token'; do
  if dp secrets plan-lab knowledge >/dev/null 2>&1; then exit 1; fi
  [[ $(< "$knowledge") == rotated-fixture-key ]]
done
print 'PASS: Plan MCP activation, endpoint guard, token rotation, Knowledge delivery and file modes'
