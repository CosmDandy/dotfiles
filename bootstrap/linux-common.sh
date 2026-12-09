#!/usr/bin/env zsh

source "${${(%):-%x}:A:h}/common.sh"

PROFILE="${PROFILE:-$(cat "$HOME/.dotfiles-profile" 2>/dev/null || echo devops)}"
case "$PROFILE" in core|devops) ;; *) echo "Unsupported profile: $PROFILE" >&2; exit 2;; esac

load_linux_nix() {
  # The single-user Nix profile needs both HOME and USER; supply USER in non-login sessions.
  export USER="${USER:-$(id -un)}"

  # Source existing Nix profiles before probing PATH: non-login shells may not load them,
  # and reinstalling a daemon can fail on its existing profile backups.
  local nix_profile
  for nix_profile in \
    /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh \
    "$HOME/.nix-profile/etc/profile.d/nix.sh"; do
    if [[ -e "$nix_profile" ]]; then . "$nix_profile"; fi
  done
}

prepare_linux_checkout() {
  # Bridge symlinks: the home modules reference ~/dotfiles, the configs
  # historically ~/.dotfiles, and DevPod's clone path is not configurable.
  [[ "$DOTFILES_ROOT" != "$HOME/.dotfiles" && ! -e "$HOME/.dotfiles" ]] && ln -sf "$DOTFILES_ROOT" "$HOME/.dotfiles"
  [[ "$DOTFILES_ROOT" != "$HOME/dotfiles" && ! -e "$HOME/dotfiles" ]] && ln -sf "$DOTFILES_ROOT" "$HOME/dotfiles"

  # Require the private Git include before activation: Git silently falls back to
  # the personal identity and signing key if it is missing. Check the file, not just Git's exit status.
  print_section "Initializing private submodule"
  if ! { git -C "$DOTFILES_ROOT" submodule update --init --depth 1 private || git -C "$DOTFILES_ROOT" submodule update --init private; } \
     || [[ ! -f "$DOTFILES_ROOT/private/git/includes.conf" ]]; then
    echo "✖ FATAL: сабмодуль private не подтянулся." >&2
    echo "  Без него git подставит личную идентичность в рабочих репозиториях" >&2
    echo "  и подпишет коммиты не тем ключом — молча." >&2
    echo "  Причина обычно одна: в контейнер не проброшен ssh-агент с ключом к" >&2
    echo "  github.com (см. IdentityAgent в блоке Host *.devpod на хосте)." >&2
    exit 1
  fi
}

set_linux_login_shell() {
  local ZSH_PATH CURRENT_SHELL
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
}
