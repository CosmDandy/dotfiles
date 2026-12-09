#!/usr/bin/env zsh

set -e
START_TIME=$(date +%s)

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLATFORM_DIR="$(dirname "$SCRIPT_DIR")"
source "$PLATFORM_DIR/common.sh"

# Thin bootstrap: packages, symlinks and installers are declared in
# platform/nix/home/ and applied by a single home-manager switch. Only the
# irreducible minimum lives here.
#
# Bare Linux installs may build. Image provisioning must never silently turn a
# cache miss into a full per-workspace build (including Terraform).
PROFILE="${PROFILE:-$(cat "$HOME/.dotfiles-profile" 2>/dev/null || echo devops)}"
case "$PROFILE" in core|devops) ;; *) echo "Unsupported profile: $PROFILE" >&2; exit 2;; esac
prebuilt=false
[[ ! -e /etc/devcontainer-prebuilt ]] || prebuilt=true
allow_build=false
for option in "$@"; do
  case "$option" in
    --prebuilt) prebuilt=true ;;
    --allow-local-build) allow_build=true ;;
    *) echo "Unknown install option: $option" >&2; exit 2 ;;
  esac
done
use_image=false
if $prebuilt && ! $allow_build; then
  key=$(cd "$DOTFILES_ROOT" && "$SCRIPT_DIR/image-key")
  if [[ "$key" != "$(cat "$HOME/.dotfiles-generation" 2>/dev/null)" ||
        "$PROFILE" != "$(cat "$HOME/.dotfiles-profile" 2>/dev/null)" ]]; then
    echo "Incompatible prebuilt environment. Required image: ghcr.io/cosmdandy/devcontainer:${PROFILE}-env-${key}" >&2
    echo "Wait for CI to publish it, then pull and recreate. No local build started." >&2
    echo "To explicitly build in this workspace: PROFILE=$PROFILE $SCRIPT_DIR/install.sh --allow-local-build" >&2
    exit 1
  fi
  use_image=true
fi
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

# The single-user Nix profile needs both HOME and USER; supply USER in non-login sessions.
export USER="${USER:-$(id -un)}"

# Source existing Nix profiles before probing PATH: non-login shells may not load them,
# and reinstalling a daemon can fail on its existing profile backups.
for nix_profile in \
  /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh \
  "$HOME/.nix-profile/etc/profile.d/nix.sh"; do
  [[ -e "$nix_profile" ]] && . "$nix_profile"
done

# NOTE: --no-channel-add — packages come from flake.lock, and the default
# channel would pull ~400MB of unpinned tree.
if ! command -v nix &> /dev/null; then
  if $use_image; then
    echo "Missing Nix in prebuilt image: ghcr.io/cosmdandy/devcontainer:${PROFILE}-env-${key}" >&2
    exit 1
  fi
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

# Bridge symlinks: the home modules reference ~/dotfiles, the configs
# historically ~/.dotfiles, and DevPod's clone path is not configurable.
[[ "$DOTFILES_ROOT" != "$HOME/.dotfiles" && ! -e "$HOME/.dotfiles" ]] && ln -sf "$DOTFILES_ROOT" "$HOME/.dotfiles"
[[ "$DOTFILES_ROOT" != "$HOME/dotfiles" && ! -e "$HOME/dotfiles" ]] && ln -sf "$DOTFILES_ROOT" "$HOME/dotfiles"

# Try a shallow submodule fetch first, then retry without a depth limit if the pinned commit is unavailable.
submodule_init() {
  git -C "$DOTFILES_ROOT" submodule update --init --depth 1 "$1" 2>/dev/null \
    || git -C "$DOTFILES_ROOT" submodule update --init "$1"
}

# Require the private Git include before activation: Git silently falls back to
# the personal identity and signing key if it is missing. Check the file, not just Git's exit status.
print_section "Initializing private submodule"
if ! submodule_init private \
   || [[ ! -f "$DOTFILES_ROOT/private/git/includes.conf" ]]; then
  echo "✖ FATAL: сабмодуль private не подтянулся." >&2
  echo "  Без него git подставит личную идентичность в рабочих репозиториях" >&2
  echo "  и подпишет коммиты не тем ключом — молча." >&2
  echo "  Причина обычно одна: в контейнер не проброшен ssh-агент с ключом к" >&2
  echo "  github.com (см. IdentityAgent в блоке Host *.devpod на хосте)." >&2
  exit 1
fi

# The whole user space in one switch: packages, symlinks and activation hooks,
# pinned by flake.lock. Attribute: <user>-<profile>-<arch>, see
# platform/nix/flake.nix
FLAKE_DIR="$DOTFILES_ROOT/platform/nix"
HM_CONFIG="$(whoami)-${PROFILE}-$(uname -m)-linux"

if $use_image; then
  print_section "Prebuilt generation matches — skipping home-manager switch"
  bash "$DOTFILES_ROOT/tools/claude/install-resources.sh"
else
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
  # A local switch invalidates the baked marker even if activation fails.
  rm -f "$HOME/.dotfiles-generation"
  echo "$PROFILE" > "$HOME/.dotfiles-profile"
  if command -v home-manager &> /dev/null; then
    home-manager switch --flake "$FLAKE_DIR#${HM_CONFIG}" -b hm-backup
  else
    nix run --inputs-from "$FLAKE_DIR" home-manager -- switch --flake "$FLAKE_DIR#${HM_CONFIG}" -b hm-backup
  fi
fi

# Keep the selected profile for the next install.
echo "$PROFILE" > "$HOME/.dotfiles-profile"

# System level (sudo): outside home-manager's reach. Already done in the
# prebuilt image — these steps are idempotent and return instantly.
print_section "Setting default shell to zsh"
# NOTE: the SYSTEM zsh wins for the login shell, even once the profile has one
# of its own. /etc/passwd would otherwise point inside ~/.nix-profile, and a
# profile that is broken or simply not there yet leaves no way to log in.
if [[ -x /usr/bin/zsh ]]; then
  ZSH_PATH=/usr/bin/zsh
else
  ZSH_PATH="$(command -v zsh)"
fi
# Read the registered login shell from passwd; an inherited SHELL can disagree.
CURRENT_SHELL="$(getent passwd "$(whoami)" | cut -d: -f7)"
if [[ "$CURRENT_SHELL" != "$ZSH_PATH" ]]; then
  # Match the entire /etc/shells entry, not a substring.
  grep -qx "$ZSH_PATH" /etc/shells 2>/dev/null \
    || echo "$ZSH_PATH" | sudo tee -a /etc/shells >/dev/null
  # Use sudo because plain chsh asks PAM for a password the container user lacks.
  sudo chsh -s "$ZSH_PATH" "$(whoami)" \
    || echo "warn: не удалось сменить шелл на zsh — останется $CURRENT_SHELL"
fi

# Override the Europe/Moscow default with CONTAINER_TZ.
CONTAINER_TZ="${CONTAINER_TZ:-Europe/Moscow}"
if [[ -f "/usr/share/zoneinfo/$CONTAINER_TZ" ]]; then
  print_section "Setting timezone to ${CONTAINER_TZ}"
  sudo ln -sf "/usr/share/zoneinfo/$CONTAINER_TZ" /etc/localtime
  echo "$CONTAINER_TZ" | sudo tee /etc/timezone >/dev/null
fi

END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))
MINUTES=$((ELAPSED / 60))
SECS=$((ELAPSED % 60))

print_section "Setup complete. Script execution time: ${MINUTES}m ${SECS}s"
