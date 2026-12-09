#!/usr/bin/env bash
set -e

# The prebuilt marker skips system prep, including redundant apt work.
if [[ -f /etc/devcontainer-prebuilt ]]; then
  echo "prebuilt image ($(cat "$HOME/.dotfiles-profile" 2>/dev/null || echo '?')) — system prep baked in, skipping"
  # This touches the unversioned dump only; the repo's zsh uses .zcompdump-${ZSH_VERSION}.
  if [[ -f "$HOME/.zcompdump" ]]; then
    touch "$HOME/.zcompdump"
  fi
  exit 0
fi

echo 'en_US.UTF-8 UTF-8' | sudo tee /etc/locale.gen
sudo locale-gen
sudo update-locale LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

# Set CONTAINER_TZ at creation to override the Europe/Moscow default.
CONTAINER_TZ="${CONTAINER_TZ:-Europe/Moscow}"
if [[ -f "/usr/share/zoneinfo/$CONTAINER_TZ" ]]; then
  sudo ln -sf "/usr/share/zoneinfo/$CONTAINER_TZ" /etc/localtime
  echo "$CONTAINER_TZ" | sudo tee /etc/timezone >/dev/null
fi

sudo chsh -s /usr/bin/zsh "$USER"

# Mason needs python3-venv.
sudo apt-get update && sudo apt-get install -y python3-pip python3-venv
