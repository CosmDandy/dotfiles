#!/usr/bin/env zsh
set -eu
root=${0:A:h:h:h}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp DOTFILES_DIR=$tmp/dot XDG_CACHE_HOME=$tmp/cache XDG_STATE_HOME=$tmp/state
source "$root/tools/zsh/conf.d/devpod.zsh"
local -a reply
_dp_auto_names
[[ ${(j:,:)reply} == age,github,gitlab,knowledge,pi-ws,itsaplan ]]
_dp_secrets() { print -r -- "$*" >> "$tmp/deliveries"; }
_dp_pull() { :; }
_dp_up_one() { print -r -- "$1" >> "$tmp/up"; }
devpod() { [[ $1 == list ]] && print -r -- '[]'; }
if output=$(dp new demo repo core local 2>&1); then exit 1; fi
[[ $output == *'missing '*'private/devpod/pi-ws/provision'* && ! -e $tmp/up ]]
_DP_AUTO_FILE=$tmp/policy
print gitlab > "$tmp/policy"
if output=$(dp new demo repo core local 2>&1); then exit 1; fi
[[ $output == *'missing or invalid '*'private/devpod/gitlab_known_hosts'* && ! -e $tmp/up ]]
printf '%s\n' knowledge '#pi-ws' itsaplan knowledge > "$tmp/policy"
dp new demo repo core local >/dev/null
[[ $(< "$tmp/deliveries") == 'demo knowledge itsaplan' ]]
printf '%s\n' claude env > "$tmp/policy"
dp new work repo devops remote >/dev/null
[[ $(tail -1 "$tmp/deliveries") == 'work claude env' ]]
: > "$tmp/policy"
_dp_restore_secrets empty
[[ $(wc -l < "$tmp/deliveries") -eq 2 ]]
printf '%s\n' github unknown > "$tmp/policy"
if output=$(dp new invalid repo core remote 2>&1); then exit 1; fi
[[ $output == *'unknown automatic module: unknown'* && $(wc -l < "$tmp/up") -eq 2 && $(wc -l < "$tmp/deliveries") -eq 2 ]]
DP_SNAPSHOT=$tmp/snapshot
printf '%s\n' $'demo\trunning\tlocal\t-\tu\t-\t-\trepo\t-\t-\t00000010' > "$DP_SNAPSHOT"
printf '%s\n' pi-ws itsaplan > "$tmp/policy"
_dp_snapshot_refresh() { :; }
_dp_exec() { print -r -- 'own 0 - 0'; }
output=$(dp doctor demo)
[[ $output == *'missing itsaplan'* && $output != *'missing pi-ws'* && $output != *'missing claude'* ]]
mkdir "$tmp/ui"
cp "$root/tools/devpod/"{preview.zsh,secret-policy.zsh} "$tmp/ui/"
cp "$tmp/policy" "$tmp/ui/auto-secrets"
output=$(zsh "$tmp/ui/preview.zsh" demo "$DP_SNAPSHOT")
[[ $output == *pi-ws* && $output == *'dp secrets demo itsaplan'* && $output != *claude* && $output != *'work env'* ]]
print 'PASS: shared defaults, overrides, disabled or unknown modules, missing Pi client, empty selection, preview and doctor'
