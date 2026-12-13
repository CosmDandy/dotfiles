{
  config,
  lib,
  pkgs,
  ...
}:
let
  # The live working copy: devpod clones into ~/dotfiles on Linux, while on macOS the
  # repo lives in ~/.dotfiles.
  dotfiles = "${config.home.homeDirectory}/${
    if pkgs.stdenv.hostPlatform.isDarwin then ".dotfiles" else "dotfiles"
  }";
  # NOTE: a symlink to the file in the clone, NOT a copy in the store — an edit in the
  # repo takes effect without a home-manager switch. Keep it that way.
  link = path: config.lib.file.mkOutOfStoreSymlink "${dotfiles}/${path}";
in
{
  home.file = {
    ".local/bin/upd".source = link "tools/update/upd";
    ".tmux.conf".source = link "tools/tmux/.tmux.conf";
    # .zshenv can disable the distro's compinit before it runs.
    ".zshenv".source = link "tools/zsh/.zshenv";
    ".zprofile" =
      if pkgs.stdenv.hostPlatform.isDarwin then
        {
          text = ''
            source "${dotfiles}/tools/zsh/.zprofile"
            if [[ -r ~/.orbstack/shell/init.zsh ]]; then
              source ~/.orbstack/shell/init.zsh
              typeset -U PATH path fpath
            fi
          '';
        }
      else
        { source = link "tools/zsh/.zprofile"; };
    ".zshrc".source = link "tools/zsh/.zshrc";
    ".zsh/completions".source = link "tools/zsh/completions";
    ".gitignore_global".source = link "tools/git/.gitignore_global";
    ".gitconfig".source = link "tools/git/.gitconfig";
    ".allowed_signers".source = link "tools/git/.allowed_signers";
    # Leave SSH config in darwin.nix: Linux SSH may reject macOS-only options and newer algorithms.
    ".git-hooks".source = link "tools/git/hooks";
    ".claude/CLAUDE.md".source = link "tools/claude/CLAUDE.md";
    ".claude/settings.json".source = link "tools/claude/settings.json";
    ".claude/keybindings.json".source = link "tools/claude/keybindings.json";

  };

  xdg.dataFile."nvim/nix-plugins/blink.cmp".source = pkgs.vimPlugins.blink-cmp;

  xdg.configFile = {
    # Link the private identities directory so new work identities need no public config changes.
    # Keep it separate from ~/.config/git, which Git uses for its own ignore and global config files.
    "git-identities".source = link "private/git";
    # Shared by both platforms: it wires up nix-direnv, which is needed in the container
    # too. Project-specific functions deliberately live in the repository's own .envrc.
    "direnv/direnvrc".source = link "tools/direnv/direnvrc";
    "lazygit/config.yml".source = link "tools/lazygit/config.yml";
    "lazygit/theme-light.yml".source = link "tools/lazygit/theme-light.yml";
    "lazygit/theme-dark.yml".source = link "tools/lazygit/theme-dark.yml";
    "starship.toml".source = link "tools/starship/starship.toml";
    "atuin/config.toml".source = link "tools/atuin/config.toml";
    "nvim".source = link "tools/nvim";
    # Fallback rule set for projects without a ruff config of their own; conform and
    # nvim-lint both run plain ruff, so both read it.
    "ruff/ruff.toml".source = link "tools/ruff/ruff.toml";
    # Same idea for yamllint: used only where the project has no .yamllint.
    "yamllint/config".source = link "tools/yamllint/config";
    "btop/btop.conf".source = link "tools/btop/btop.conf";
    # Link k9s files individually so the theme wrapper can replace skins/solarized.yaml without modifying the clone.
    "k9s/config.yaml".source = link "tools/k9s/config.yaml";
    "k9s/aliases.yaml".source = link "tools/k9s/aliases.yaml";
    "k9s/hotkeys.yaml".source = link "tools/k9s/hotkeys.yaml";
    "k9s/plugins.yaml".source = link "tools/k9s/plugins.yaml";
    "k9s/views.yaml".source = link "tools/k9s/views.yaml";
    "k9s/skins/solarized-dark.yaml".source = link "tools/k9s/skins/solarized-dark.yaml";
    "k9s/skins/solarized-light.yaml".source = link "tools/k9s/skins/solarized-light.yaml";
  };

  home.activation = {
    secureZshCache = lib.hm.dag.entryBetween [ "linkGeneration" ] [ "writeBoundary" ] ''
      run ${pkgs.zsh}/bin/zsh -f ${../../tools/zsh/cache-permissions.zsh}
    '';

    # Kube and Talos configs are brought in by hand.
    dotfilesDirs = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
      run mkdir -p "$HOME/projects" "$HOME/work" "$HOME/.kube/configs" "$HOME/.talos"
    '';

    # The active k9s skin is a mutable symlink the k9s.zsh wrapper flips by theme, so it
    # cannot be home.file — only a default when missing.
    k9sDefaultSkin = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
      skinDir="${config.xdg.configHome}/k9s/skins"
      if [ -d "$skinDir" ] && [ ! -e "$skinDir/solarized.yaml" ]; then
        run ln -sf solarized-dark.yaml "$skinDir/solarized.yaml"
      fi
    '';
  };
  # SSH maintains known_hosts locally; do not publish a record of contacted hosts.
}
