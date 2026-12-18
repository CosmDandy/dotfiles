#!/usr/bin/env bash
set -uo pipefail

# Non-privileged cleanup for manual or launchd runs; upd owns system profile cleanup.
# Usage: ./cleanup-mac.sh [--dry-run] [--deep]
#
# Leave VM and container state, dictation data, speech models, and Neovim's
# plugin and Mason trees alone. Reserve expensive-to-rebuild caches, including
# Hyprnote's compiled models, for --deep.

export PATH="/opt/homebrew/bin:/run/current-system/sw/bin:/nix/var/nix/profiles/default/bin:$HOME/.nix-profile/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"

LOG_PREFIX="[cleanup-mac]"
DRY_RUN=""
DEEP=""
FREED=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --deep)    DEEP=1 ;;
    *) echo "$LOG_PREFIX неизвестный аргумент: $arg" >&2; exit 2 ;;
  esac
done

log() { echo "$LOG_PREFIX $*"; }

human() {
  awk -v k="$1" 'BEGIN {
    if (k >= 1048576)   printf "%.1f ГБ", k / 1048576
    else if (k >= 1024) printf "%.0f МБ", k / 1024
    else                printf "%d КБ", k
  }'
}

free_kb() { df -k /System/Volumes/Data | awk 'NR==2 {print $4}'; }

reclaim() {
  local path="$1" label="$2" kb
  [[ -e "$path" ]] || return 0
  kb=$(du -sk "$path" 2>/dev/null | awk '{print $1}')
  [[ -n "$kb" ]] || return 0
  [[ "$kb" -gt 0 ]] || return 0
  if [[ -n "$DRY_RUN" ]]; then
    FREED=$((FREED + kb))
    log "  · $label — $(human "$kb")"
  # Count a path only after removal succeeds; rm errors are suppressed.
  elif rm -rf "$path" 2>/dev/null; then
    FREED=$((FREED + kb))
    log "  · $label — освобождено $(human "$kb")"
  fi
}

# Report cache footprint separately when the owning tool decides what to remove.
report() {
  local path="$1" label="$2" kb
  [[ -e "$path" ]] || return 0
  kb=$(du -sk "$path" 2>/dev/null | awk '{print $1}')
  [[ -n "$kb" ]] || return 0
  log "  · $label — сейчас $(human "$kb"), не удаляется"
}

warm_cache() {
  if [[ -n "$DEEP" ]]; then
    reclaim "$@"
  else
    report "$@"
  fi
}

run_tool() {
  local label="$1"; shift
  if [[ -n "$DRY_RUN" ]]; then
    log "  · $label — будет выполнено: $*"
    return 0
  fi
  "$@" >/dev/null 2>&1 || log "  · $label пропущен"
}

BEFORE=$(free_kb)
[[ -n "$DRY_RUN" ]] && log "режим dry-run: ничего не удаляется"

log "Пакетные менеджеры..."
run_tool "Homebrew" brew cleanup --prune=all
run_tool "npm" npm cache clean --force
command -v bun >/dev/null && run_tool "bun" bun pm cache rm
UV_LOCK_TIMEOUT=10 run_tool "uv" uv cache prune
# Expire old user generations without wiping rollback history; upd manages system history.
run_tool "nix (профиль пользователя)" nix-collect-garbage --delete-older-than 3d
# Deduplicate referenced store files with hard links. Run after garbage
# collection so optimisation does not hash files about to be removed.
run_tool "nix (дедупликация store)" nix-store --optimise

# NOTE: dangling layers and the build cache only. No `system prune -a` and no container
# removal — the working devpod images must survive the cleanup.
if docker info >/dev/null 2>&1; then
  log "Docker/OrbStack..."
  run_tool "висячие образы" docker image prune -f
  if [[ -n "$DEEP" ]]; then
    run_tool "кэш сборки" docker builder prune -f
  fi
else
  log "Docker не запущен — пропуск"
fi

log "Кэши приложений..."
warm_cache "$HOME/.cache/nvim" "кэш Neovim"
# Downloaded .vsix files stay behind after an extension installs; CachedData is warmed JS
# bytecode VS Code rebuilds on the next launch.
reclaim "$HOME/Library/Application Support/Code/CachedExtensionVSIXs" "VS Code: пакеты расширений"
warm_cache "$HOME/Library/Application Support/Code/CachedData" "VS Code: прогретый код"

log "Кэши сборки..."
warm_cache "$HOME/Library/Caches/go-build" "кэш сборки Go"
reclaim "$HOME/Library/Caches/pip" "кэш pip"
# This is the evaluation cache, not the store; Nix rebuilds it on demand.
warm_cache "$HOME/.cache/nix" "кэш вычисления nix"
# Application logs can grow without rotation.
reclaim "$HOME/Library/Logs" "логи приложений"

report "$HOME/.cache/uv" "кэш uv"

# Sparkle/Tauri leave downloaded update installers here and never clean up after
# themselves — dead weight once installed.
log "Скачанные обновления приложений..."
while IFS= read -r updates_dir; do
  reclaim "$updates_dir" "$(basename "$(dirname "$updates_dir")")"
done < <(find "$HOME/Library/Caches" -maxdepth 2 -type d -name updates 2>/dev/null)

if [[ -n "$DEEP" ]]; then
  log "Глубокая чистка..."
  reclaim "$HOME/Library/Caches/com.hyprnote.stable/com.apple.e5rt.e5bundlecache" \
    "скомпилированные ANE-модели Hyprnote"
  # Browser binaries, restored by `playwright install`. Deep only: the download
  # is large and comes back over the network.
  reclaim "$HOME/Library/Caches/ms-playwright" "браузеры Playwright"
  # Base images are slow to download again. This cache does not contain the VMs.
  reclaim "$HOME/Library/Caches/lima" "кэш образов lima"
fi

AFTER=$(free_kb)
log "Учтено к освобождению: $(human "$FREED")"
if [[ -z "$DRY_RUN" ]]; then
  DELTA=$((AFTER - BEFORE))
  [[ "$DELTA" -lt 0 ]] && DELTA=0
  log "Свободно на диске: $(human "$BEFORE") → $(human "$AFTER") (+$(human "$DELTA"))"
fi
log "Готово"
