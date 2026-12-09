#!/usr/bin/env zsh

set -e
START_TIME=$(date +%s)

source "${0:A:h}/linux-common.sh"
(( $# == 0 )) || { print -u2 "Unknown install option: $1"; exit 2; }
print_section "Profile: ${PROFILE}"

# In auto mode, use a daemon with separate build users when systemd is running,
# including in OrbStack VMs. Use single-user Nix otherwise. Choose explicitly:
# the upstream installer defaults to single-user without a terminal.
NIX_INSTALL="${NIX_INSTALL:-auto}"
if [[ "$NIX_INSTALL" == "auto" ]]; then
  if [[ -d /run/systemd/system ]]; then
    NIX_INSTALL=multi
  else
    NIX_INSTALL=single
  fi
fi

load_linux_nix

# NOTE: --no-channel-add — packages come from flake.lock, and the default
# channel would pull ~400MB of unpinned tree.
if ! command -v nix &> /dev/null; then
  print_section "Installing Nix (${NIX_INSTALL}-user)"
  NIX_INSTALLER=/tmp/nix-install.sh
  curl -fsSL https://nixos.org/nix/install -o "$NIX_INSTALLER"
  if [[ "$NIX_INSTALL" == "multi" ]]; then
    # --yes: the daemon installer is interactive by default and there is no tty.
    sh "$NIX_INSTALLER" --daemon --yes --no-channel-add
    . /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
  else
    sh "$NIX_INSTALLER" --no-daemon --no-channel-add
    . "$HOME/.nix-profile/etc/profile.d/nix.sh"
  fi
  rm -f "$NIX_INSTALLER"
fi

# Flakes are needed by home-manager; vanilla nix does not enable them.
mkdir -p "$HOME/.config/nix"
if ! grep -q "experimental-features" "$HOME/.config/nix/nix.conf" 2>/dev/null; then
  echo "experimental-features = nix-command flakes" >> "$HOME/.config/nix/nix.conf"
fi

# With a daemon the CLIENT config above is only half of it: the daemon carries
# its own settings and its own idea of who is allowed to override them.
# NOTE: trusted-users is what lets this user pass substituters and similar
# settings through to a build at all. Without it the daemon ignores them in
# silence, and the only symptom is a rebuild where a cache hit was expected.
if [[ -S /nix/var/nix/daemon-socket/socket ]]; then
  NIX_CONF=/etc/nix/nix.conf
  nix_conf_changed=""
  grep -q "experimental-features" "$NIX_CONF" 2>/dev/null \
    || { echo "experimental-features = nix-command flakes" | sudo tee -a "$NIX_CONF" >/dev/null; nix_conf_changed=1; }
  grep -q "^trusted-users" "$NIX_CONF" 2>/dev/null \
    || { echo "trusted-users = root $(whoami)" | sudo tee -a "$NIX_CONF" >/dev/null; nix_conf_changed=1; }
  [[ -n "$nix_conf_changed" ]] && sudo systemctl restart nix-daemon
fi

prepare_linux_checkout

# The whole user space in one switch: packages, symlinks and activation hooks,
# pinned by flake.lock. Attribute: <user>-<profile>-<arch>, see
# nix/flake.nix
FLAKE_DIR="$DOTFILES_ROOT/nix"
HM_CONFIG="$(whoami)-${PROFILE}-$(uname -m)-linux"

print_section "Activating home-manager configuration: ${HM_CONFIG}"
# NOTE: prefer the home-manager CLI from the profile. It is a thin wrapper
# that builds "<flake>#…activationPackage", so modules and packages come from
# flake.lock either way — while `nix run` rebuilds the home-manager package
# with its full closure (nix, nixos-option, man-db), which nix-collect-garbage
# swept during the image build and which therefore downloaded again on EVERY
# devpod up: 106 paths, 66.8 MiB, ~50s. A bare image without the profile falls
# into the else, where `nix run` is the only way. --inputs-from resolves
# home-manager through the repo's flake.lock, not a fresh master; -b sends
# files HM would refuse to overwrite to *.hm-backup.
# NOTE: the marker goes in before the switch, not only after it — the
# activation's mason step reads it through lsp.lua to pick the profile's tools.
echo "$PROFILE" > "$HOME/.dotfiles-profile"
if command -v home-manager &> /dev/null; then
  home-manager switch --flake "$FLAKE_DIR#${HM_CONFIG}" -b hm-backup
else
  nix run --inputs-from "$FLAKE_DIR" home-manager -- switch --flake "$FLAKE_DIR#${HM_CONFIG}" -b hm-backup
fi

set_linux_login_shell

END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))
MINUTES=$((ELAPSED / 60))
SECS=$((ELAPSED % 60))

print_section "Setup complete. Script execution time: ${MINUTES}m ${SECS}s"
