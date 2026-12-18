#!/usr/bin/env zsh

set -e

# NOTE: Restore Homebrew's PATH after nix-darwin's `/etc/zshenv` resets it.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

# Manage deliberate overrides through `orb config`, not a symlink: OrbStack rewrites its config
# files. Leave machine-specific settings to OrbStack.

typeset -A ORB_CONFIG=(
  # NOTE: These are limits, not reservations; leave enough CPU and memory for macOS.
  cpu                        6
  memory_mib                 4096

  mount_hide_shared          true
  rosetta                    true
  app.start_at_login         true
  power.pause_in_sleep       true

  docker.expose_ports_to_lan true

  k8s.enable                 false
)

apply_orb_config() {
  if ! command -v orb >/dev/null 2>&1; then
    echo "⊘ orb CLI не найден — пропускаю настройку OrbStack"
    return 0
  fi

  # NOTE: Start OrbStack before applying settings.
  echo "→ ensuring OrbStack is running…"
  orb start

  local key value current
  local -A snapshot
  for key in ${(k)ORB_CONFIG}; do
    if ! current=$(orb config get "$key") || [[ -z $current ]]; then
      print -u2 -r -- "Failed to read OrbStack setting: $key"
      return 1
    fi
    snapshot[$key]=$current
  done

  for key in ${(k)ORB_CONFIG}; do
    value="${ORB_CONFIG[$key]}"
    current="${snapshot[$key]}"
    if [[ "$current" == "$value" ]]; then
      echo "✓ $key = $value"
    else
      orb config set "$key" "$value"
      echo "→ $key: $current → $value"
    fi
  done
}

apply_orb_config
