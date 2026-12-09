#!/usr/bin/env bash
set -euo pipefail

LOG_PREFIX="[devpod-nix-gc]"

# Include stopped workspaces so they are not skipped indefinitely. Start them
# only for garbage collection, then stop them again.
CONTAINERS=$(docker ps -a --filter "label=devpod.user" --format '{{.Names}} {{.State}}')

if [[ -z "$CONTAINERS" ]]; then
  echo "$LOG_PREFIX No devpod containers found"
  exit 0
fi

while read -r name state; do
  [[ -z "$name" ]] && continue
  was_stopped=false

  if [[ "$state" != "running" ]]; then
    echo "$LOG_PREFIX Starting stopped container: $name"
    docker start "$name"
    was_stopped=true
    sleep 5
  fi

  echo "$LOG_PREFIX Cleaning: $name"
  docker exec -u cosmdandy -e HOME=/home/cosmdandy -e USER=cosmdandy "$name" bash -c '
    . ~/.nix-profile/etc/profile.d/nix.sh
    nix-collect-garbage -d
  ' && rc=0 || rc=$?
  # Preserve docker exec's exit status; `if !` would invert it.
  case "$rc" in
    0) echo "$LOG_PREFIX OK: $name" ;;
    *) echo "$LOG_PREFIX FAILED (код $rc): $name" ;;
  esac

  if $was_stopped; then
    echo "$LOG_PREFIX Stopping container back: $name"
    docker stop "$name"
  fi
done <<< "$CONTAINERS"

echo "$LOG_PREFIX Done"
