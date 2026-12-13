#!/usr/bin/env zsh
set -eu
source "${0:A:h:h}/zsh/conf.d/devpod.zsh"

_dp_ws_field() { return 0; }
_dp_log() { return 0; }
_dp_secrets() { return 0; }
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
_DP_AUTO_FILE=$tmp/modules
print pi-ws > "$_DP_AUTO_FILE"
_dp_pi_program() { REPLY=$tmp/provision; }
printf '%s\n' '#!/bin/sh' 'test "$2" = --check || exit 99' 'test "$1" != blocked || exit 2' > "$tmp/provision"
chmod +x "$tmp/provision"
devpod() {
  [[ $1 == up && $3 == --recreate ]] || return 99
  print -r -- "up:$2"
  [[ $2 != failed ]]
}

output=$(dp recreate blocked allowed) && exit 1 || rc=$?
[[ $rc == 2 && $output != *up:blocked* && $output == *up:allowed* ]]
output=$(dp recreate blocked failed allowed) && exit 1 || rc=$?
[[ $rc == 1 && $output == *up:failed* && $output == *up:allowed* ]]

: > "$_DP_AUTO_FILE"
unfunction _dp_pi_program
output=$(dp recreate legacy)
[[ $output == *up:legacy* ]]
print 'PASS: recreate preflight, batch status, and disabled Pi preflight'
