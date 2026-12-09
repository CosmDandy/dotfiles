#!/usr/bin/env zsh

# `load` starts `reload-sync`; each reload starts the next wait and leaves the current rows
# visible until the replacement arrives.
# Usage: await-rows.zsh <fresh-rows> <fallback-rows> [seconds]

emulate -L zsh

local fresh=$1 fallback=$2
# Bound each idle wait; on timeout, reuse the fallback.
local -F wait_s=${3:-600} step=0.1
local -F waited=0

# NOTE: Writers publish by rename, so file existence marks a complete table.
while (( waited < wait_s )) && [[ ! -f $fresh ]]; do
  sleep $step
  (( waited += step ))
done

# Promote fresh rows to the fallback for the next wait.
if [[ -f $fresh ]]; then
  mv -f -- $fresh $fallback 2>/dev/null || cat -- $fresh
fi

# NOTE: If no fresh table arrives, replay the fallback. A published empty table is valid.
[[ -f $fallback ]] && cat -- $fallback
