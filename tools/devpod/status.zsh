#!/usr/bin/env zsh

# Picker header: report unanswered probes or a refresh over stale rows; otherwise print nothing.
# Usage: status.zsh <snapshot>

emulate -L zsh
zmodload -F zsh/stat b:zstat
zmodload zsh/datetime

local snap=$1
[[ -s $snap ]] || exit 0

local Y=$'\e[38;2;181;137;0m' M=$'\e[38;2;88;110;117m' O=$'\e[0m'

local -a m
zstat -A m +mtime -- $snap 2>/dev/null || exit 0
local -i s=$(( EPOCHSECONDS - m[1] ))
local age
if (( s >= 3600 )); then age="$(( s / 3600 ))h$(( s % 3600 / 60 ))m"
elif (( s >= 60 )); then age="$(( s / 60 ))m"
else age="${s}s"; fi

# Column 2 is the state, column 4 the provider host ("-" is the local docker).
local -aU silent
local line
local -a c
for line in ${(f)"$(< $snap)"}; do
  c=(${(ps:\t:)line})
  [[ $c[2] == unknown ]] && silent+=(${${c[4]}/#-/local docker})
done

# NOTE: Snapshot temp files are a best-effort refresh marker; interrupted runs can leave one
# behind.
local -a busy=( $snap.*(N) )

if (( $#silent )); then
  print -r -- "${Y}⚠ ${(j:, :)silent} not answering — VPN down?${O}"
elif (( $#busy && s >= 60 )); then
  print -r -- "${M}↻ refreshing — states are ${age} old${O}"
fi
