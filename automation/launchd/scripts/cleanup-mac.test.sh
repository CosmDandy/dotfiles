#!/usr/bin/env bash
set -euo pipefail

script=$(dirname "$0")/cleanup-mac.sh
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
home="$sandbox/home"
bin="$sandbox/bin"
mkdir -p "$bin" "$home/.cache/nvim" "$home/.cache/nix" "$home/Library/Caches/go-build" \
  "$home/Library/Application Support/Code/CachedData" \
  "$home/Library/Application Support/Code/CachedExtensionVSIXs"

for tool in awk find; do
  ln -s "$(command -v "$tool")" "$bin/$tool"
done
printf '%s\n' '#!/bin/sh' 'echo 10' > "$bin/du"
printf '%s\n' '#!/bin/sh' 'printf "header\ndisk 0 0 100\n"' > "$bin/df"
cat > "$bin/docker" <<'EOF'
#!/bin/sh
echo "$*" >> "$HOME/docker.log"
[ "$*" = info ] && [ "$ONLINE" = yes ]
EOF
chmod +x "$bin/du" "$bin/df" "$bin/docker"
awk '/^export PATH=/ {next} {print}' "$script" > "$sandbox/cleanup.sh"

check_count() {
  local count
  count=$(grep -Fc -- "$2" <<< "$output" || true)
  if [[ "$count" != "$1" ]]; then
    printf 'Expected %s occurrences of %s, got %s:\n%s\n' "$1" "$2" "$count" "$output" >&2
    exit 1
  fi
}

check_run() {
  local online=$1 builder=0 total=10 size='сейчас 10 КБ, не удаляется' label
  shift
  if [[ ${1:-} == --deep ]]; then
    total=50
    size='10 КБ'
    builder=1
  fi
  : > "$home/docker.log"
  output=$(env -i HOME="$home" PATH="$bin" ONLINE="$online" "$BASH" "$sandbox/cleanup.sh" "$@" --dry-run)
  [[ $(<"$home/docker.log") == info ]]
  for label in 'кэш Neovim' 'кэш вычисления nix' 'VS Code: прогретый код' 'кэш сборки Go'; do
    check_count 1 "$label —"
    check_count 1 "$label — $size"
  done
  check_count 1 'VS Code: пакеты расширений — 10 КБ'
  check_count 1 "Учтено к освобождению: $total КБ"
  if [[ $online == yes ]]; then
    check_count 1 'docker image prune -f'
    check_count "$builder" 'docker builder prune -f'
  else
    check_count 0 'prune -f'
    check_count 1 'Docker не запущен — пропуск'
  fi
}

check_run yes
check_run yes --deep
check_run no --deep
