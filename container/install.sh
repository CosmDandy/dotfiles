#!/usr/bin/env zsh
set -e

source "${0:A:h:h}/bootstrap/linux-common.sh"

allow_build=false
for option in "$@"; do
  case "$option" in
    --prebuilt) ;;
    --allow-local-build) allow_build=true ;;
    *) print -u2 "Unknown install option: $option"; exit 2 ;;
  esac
done

if $allow_build; then
  rm -f "$HOME/.dotfiles-generation"
  "$DOTFILES_ROOT/bootstrap/linux.sh"
else
  key=$(cd "$DOTFILES_ROOT" && ./container/image-key)
  if [[ "$key" != "$(cat "$HOME/.dotfiles-generation" 2>/dev/null)" ||
        "$PROFILE" != "$(cat "$HOME/.dotfiles-profile" 2>/dev/null)" ]]; then
    echo "Incompatible prebuilt environment. Required image: ghcr.io/cosmdandy/devcontainer:${PROFILE}-env-${key}" >&2
    echo "Wait for CI to publish it, then pull and recreate. No local build started." >&2
    echo "To build in this workspace: PROFILE=$PROFILE $DOTFILES_ROOT/container/install.sh --allow-local-build" >&2
    exit 1
  fi
  load_linux_nix
  if ! command -v nix >/dev/null; then
    print -u2 "Missing Nix in prebuilt image: ghcr.io/cosmdandy/devcontainer:${PROFILE}-env-${key}"
    exit 1
  fi
  prepare_linux_checkout
  print_section "Prebuilt generation matches — skipping home-manager switch"
  bash "$DOTFILES_ROOT/tools/claude/install-resources.sh"
  set_linux_login_shell
fi

# Override the Europe/Moscow default with CONTAINER_TZ.
CONTAINER_TZ="${CONTAINER_TZ:-Europe/Moscow}"
if [[ -f "/usr/share/zoneinfo/$CONTAINER_TZ" ]]; then
  print_section "Setting timezone to ${CONTAINER_TZ}"
  sudo ln -sf "/usr/share/zoneinfo/$CONTAINER_TZ" /etc/localtime
  echo "$CONTAINER_TZ" | sudo tee /etc/timezone >/dev/null
fi
