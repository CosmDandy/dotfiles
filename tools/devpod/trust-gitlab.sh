#!/bin/sh
set -eu
umask 077
IFS=' ' read -r endpoint algorithm key
case "$endpoint" in
  "$1"|"[$1]:"*) ;;
  *) echo 'gitlab: trusted SSH host does not match the vault host' >&2; exit 1 ;;
esac
mkdir -p "$HOME/.ssh"
file=$HOME/.ssh/known_hosts
[ ! -L "$file" ] || exit 1
tmp=$(mktemp "$file.XXXXXX")
trap 'rm -f "$tmp"' EXIT
printf '%s %s %s\n' "$endpoint" "$algorithm" "$key" > "$tmp"
ssh-keygen -lf "$tmp" >/dev/null
if [ -f "$file" ]; then
  if existing=$(ssh-keygen -F "$endpoint" -f "$file"); then
    if printf '%s\n' "$existing" | awk -v alg="$algorithm" -v key="$key" '
      $2 == alg && $3 == key { found = 1 }
      END { exit !found }
    '; then
      exit 0
    fi
    echo 'gitlab: SSH host already has a different key; verify it before replacing' >&2
    exit 1
  fi
  cp -p "$file" "$file.bak-$(date +%s)"
  cp "$file" "$tmp"
  printf '\n%s %s %s\n' "$endpoint" "$algorithm" "$key" >> "$tmp"
fi
mv "$tmp" "$file"
