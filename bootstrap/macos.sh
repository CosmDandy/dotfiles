#!/usr/bin/env zsh

set -e
START_TIME=$(date +%s)

source "${0:A:h}/common.sh"
host=$("$DOTFILES_ROOT/bootstrap/macos-host.sh" "$@")
if [[ $(uname -m) != arm64 ]]; then
  print -u2 "This macOS bootstrap requires Apple Silicon and a native arm64 shell."
  exit 1
fi

# Bootstrap of a clean machine: headless-compatible and idempotent.

# Install the command-line tools without a GUI prompt. Pass the full softwareupdate label, including spaces.
if ! xcode-select -p &>/dev/null; then
  print_section "Installing Xcode Command Line Tools"
  touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
  CLT_LABEL=$(softwareupdate -l 2>/dev/null | grep '^\* Label: Command Line Tools' | sed 's/^\* Label: //' | tail -1)
  [[ -n "$CLT_LABEL" ]] || { echo "CLT label не найден в softwareupdate -l"; exit 1; }
  sudo softwareupdate -i "$CLT_LABEL" --agree-to-license
  rm -f /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
fi

# NOTE: Rosetta 2 is needed by Intel casks; without it brew bundle fails the whole
# nix-darwin activation.
if ! arch -x86_64 /usr/bin/true 2>/dev/null; then
  print_section "Installing Rosetta 2"
  sudo softwareupdate --install-rosetta --agree-to-license
fi

print_section "Initializing submodules"
git -C "$DOTFILES_ROOT" submodule update --init --recursive -- private assets \
  || echo "warn: submodules не подтянулись (нет ssh-ключей?) — приватные симлинки будут битыми до повторного запуска"

# NOTE: order matters — darwin-rebuild inside macos-nix.sh runs brew bundle, so brew must
# already exist by then or the activation aborts with exit 2. Everything user-level
# (symlinks, devpod, orbstack, claude, MCP) is home-manager inside that same rebuild.
"$DOTFILES_ROOT/bootstrap/macos-brew.sh"

# Load brew into this shell before Home Manager links .zprofile.
[[ -x /opt/homebrew/bin/brew ]] && eval "$(/opt/homebrew/bin/brew shellenv)"

"$DOTFILES_ROOT/bootstrap/macos-nix.sh" --host "$host"

case $host in
  macbook-cosmdandy|macmini-cosmdandy) "$DOTFILES_ROOT/bootstrap/macos-extra.sh" --host "$host" ;;
esac

END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))
MINUTES=$((ELAPSED / 60))
SECS=$((ELAPSED % 60))

print_section "Setup complete. Script execution time: ${MINUTES}m ${SECS}s"

# TODO: make "sort by kind" the default on the desktop and in Finder windows
