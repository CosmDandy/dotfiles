#!/usr/bin/env zsh
set -eu
root=${0:A:h:h:h}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp XDG_CACHE_HOME=$tmp/cache XDG_STATE_HOME=$tmp/state DP_LOG=$tmp/events.tsv
source "$root/tools/zsh/conf.d/devpod.zsh"

fixture=fixture-plan-key
rbw() {
  [[ $# == 2 && $1 == get && $2 == plan-token && $fixture != locked ]] || return 1
  print -r -- "$fixture"
}
_dp_ensure_running() { [[ $1 == plan-lab ]]; }
_dp_log() { return 0; }
_dp_exec() {
  [[ $1 == plan-lab && $2 == 'install -D -m600 /dev/stdin "$HOME/.config/itsaplan/token"' ]] || return 99
  command sh -c "$2"
}

output=$(dp secrets plan-lab itsaplan 2>&1)
[[ $output == *'token delivered to plan-lab'* && $output != *$fixture* ]]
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

_dp_secrets() { print -l -- "$@"; }
output=$(_dp_restore_secrets plan-lab)
[[ $output == $'plan-lab\nclaude\nage\nenv\ngithub\ngitlab\nknowledge' ]]
print 'PASS: explicit rbw delivery over stdin, mode 0600, unsafe input rejected, excluded from automatic restore'
