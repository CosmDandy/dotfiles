#!/usr/bin/env bash
set -uo pipefail

# Login items can start before the encrypted /nix volume mounts.
# Direct symlinks in platform/nix/home/darwin.nix avoid that dependency;
# reloading AeroSpace after mount is a fallback for store-backed configs.
#
# Usage: ./wait-nix-reload.sh [--timeout N]

LOG_PREFIX="[wait-nix-reload]"
TIMEOUT=90

while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout) TIMEOUT="$2"; shift 2 ;;
    *) echo "$LOG_PREFIX неизвестный аргумент: $1" >&2; exit 2 ;;
  esac
done

log() { echo "$LOG_PREFIX $*"; }

# Check the mount table: synthetic.conf creates /nix even before the volume mounts.
nix_mounted() { /sbin/mount | grep -q ' on /nix ('; }

waited=0
until nix_mounted; do
  if (( waited >= TIMEOUT )); then
    log "/nix не смонтирован за ${TIMEOUT}s — выходим, перезагружать нечего"
    exit 0
  fi
  sleep 1
  waited=$((waited + 1))
done

if (( waited > 0 )); then
  log "/nix смонтирован через ${waited}s после старта агента"
else
  log "/nix уже был смонтирован"
fi

# AeroSpace only rereads its config on command. A missing CLI is not a reason to fail —
# the agent has done its job.
if /usr/bin/pgrep -qx AeroSpace; then
  if aerospace reload-config 2>/dev/null; then
    log "AeroSpace: конфиг перечитан"
  else
    log "AeroSpace: reload-config не отработал (CLI недоступен?)"
  fi
else
  log "AeroSpace не запущен — пропуск"
fi
