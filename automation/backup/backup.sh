#!/usr/bin/env bash
# Back up non-reproducible files to a client-side-encrypted restic repository.
# Use the local env file (see env.example) because unattended runs cannot
# depend on an unlocked password manager.
#
# Usage: ./backup.sh [--dry-run]

set -uo pipefail

# Set PATH explicitly because launchd does not load interactive shell startup files.
export PATH="/opt/homebrew/bin:/run/current-system/sw/bin:/nix/var/nix/profiles/default/bin:$HOME/.nix-profile/bin:/usr/local/bin:/usr/bin:/bin"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# writeShellScriptBin does not package the adjacent manifest. Pass its path
# explicitly for the packaged job; use the adjacent file in a checkout.
MANIFEST_FILE="${BACKUP_MANIFEST_FILE:-$SCRIPT_DIR/manifest.conf}"
ENV_FILE="${RESTIC_ENV_FILE:-$HOME/.config/restic/env}"
KEEP_DAILY="${KEEP_DAILY:-7}"
KEEP_WEEKLY="${KEEP_WEEKLY:-4}"
KEEP_MONTHLY="${KEEP_MONTHLY:-6}"
DRY_RUN=""
[ "${1:-}" = "--dry-run" ] && DRY_RUN="--dry-run"

log()  { echo "[backup] $*"; }
warn() { echo "[backup] ВНИМАНИЕ: $*" >&2; }

# Desktop notifications are best-effort outside a GUI session.
notify() {
  [ -n "${BACKUP_NO_NOTIFY:-}" ] && return 0
  osascript -e "display notification \"$1\" with title \"Бэкап\" subtitle \"$2\"" \
    >/dev/null 2>&1 || true
}

die() {
  echo "[backup] ОШИБКА: $*" >&2
  notify "$*" "бэкап не выполнен"
  exit 1
}

command -v restic >/dev/null || die "restic не найден в PATH (добавлен в platform/nix, примени darwin-rebuild switch)"

[ -f "$MANIFEST_FILE" ] || die "не найден манифест $MANIFEST_FILE"
# shellcheck source=manifest.conf
source "$MANIFEST_FILE"

if [ ! -f "$ENV_FILE" ]; then
  die "нет файла доступов $ENV_FILE — создай по образцу automation/backup/env.example"
fi
# Try GNU stat first: GNU -f reports filesystem details, not file permissions.
perms=$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE" 2>/dev/null)
[ "$perms" = "600" ] || warn "$ENV_FILE с правами $perms — должно быть 600 (chmod 600 $ENV_FILE)"
# shellcheck disable=SC1090
source "$ENV_FILE"
: "${RESTIC_REPOSITORY:?не задан в $ENV_FILE}"
: "${RESTIC_PASSWORD:?не задан в $ENV_FILE}"

log "репозиторий: $RESTIC_REPOSITORY"
[ -n "$DRY_RUN" ] && log "режим проверки, ничего не пишется"

# Require explicit repository initialization so a mistyped destination fails
# instead of silently creating an empty repository.
if ! restic cat config >/dev/null 2>&1; then
  die "репозиторий недоступен или не инициализирован. Один раз: restic init"
fi

# --- backup -----------------------------------------------------------------

existing=()
for p in "${BACKUP_PATHS[@]}"; do
  [ -e "$p" ] && existing+=("$p") || warn "пропущен несуществующий путь: $p"
done
[ ${#existing[@]} -gt 0 ] || die "ни одного пути из BACKUP_PATHS не существует"

exclude_args=()
for e in "${EXCLUDES[@]}"; do exclude_args+=(--exclude="$e"); done

log "снимаю снапшот (${#existing[@]} путей)"
restic backup $DRY_RUN \
  --tag automated \
  --exclude-caches \
  --retry-lock 10m \
  "${exclude_args[@]}" \
  "${existing[@]}" \
  || die "restic backup завершился с ошибкой"

# A snapshot can succeed with missing paths; alert separately on partial coverage.
if [ ${#existing[@]} -lt ${#BACKUP_PATHS[@]} ]; then
  notify "сохранено путей: ${#existing[@]} из ${#BACKUP_PATHS[@]}" "часть путей пропущена"
fi

# --- rotation ---------------------------------------------------------------
# Dry runs create no snapshot and must not prune existing history.
if [ -z "$DRY_RUN" ]; then
  log "ротация: --keep-daily $KEEP_DAILY --keep-weekly $KEEP_WEEKLY --keep-monthly $KEEP_MONTHLY"
  if ! restic forget --prune \
    --retry-lock 10m \
    --keep-daily "$KEEP_DAILY" \
    --keep-weekly "$KEEP_WEEKLY" \
    --keep-monthly "$KEEP_MONTHLY"; then
    # Alert separately: the snapshot succeeded, but failed pruning lets storage grow.
    warn "restic forget --prune завершился с ошибкой — политика хранения НЕ применена, старые снапшоты копятся (снапшот при этом снят)"
    notify "forget --prune упал — старые версии не подрезаны, объём в репозитории растёт" "политика хранения НЕ применена"
  fi
fi

# --- summary ----------------------------------------------------------------

if [ -z "$DRY_RUN" ]; then
  # Count snapshot objects, not field names that can also appear in nested data.
  log "снапшотов в репозитории: $(restic snapshots --json 2>/dev/null \
    | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))' 2>/dev/null || echo '?')"
  log "готово"
fi
