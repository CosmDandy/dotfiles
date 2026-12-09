{
  config,
  lib,
  pkgs,
  ...
}:
let
  dotfiles = "${config.home.homeDirectory}/.dotfiles";
  link = path: config.lib.file.mkOutOfStoreSymlink "${dotfiles}/${path}";
  after = lib.hm.dag.entryAfter [ "linkGeneration" ];
  # NOTE: hooks whose warnings must reach the summary have to run BEFORE it, and
  # entryAfter is not enough — reportWarnings is declared in hooks.nix, which is
  # shared with Linux and cannot name macOS-only hooks.
  beforeReport = lib.hm.dag.entryBetween [ "reportWarnings" ] [ "linkGeneration" ];
  w = import ./warn.nix { inherit config; };
  warn = w.mk;
  # NOTE: the activation PATH is minimal — brew binaries are found explicitly,
  # and zsh is needed for apply.sh's `env zsh` shebang: it exists in /bin, but
  # /bin is not on that PATH and the hook died with "env: zsh: No such file or
  # directory".
  hookPath = "/opt/homebrew/bin:/usr/local/bin:${
    lib.makeBinPath [
      pkgs.gnugrep
      pkgs.coreutils
      pkgs.zsh
    ]
  }";
in
{
  imports = [
    ./files.nix
    ./hooks.nix
    ./pi.nix
  ];

  # NOTE: duplicated from default.nix, which the mac does not import — without
  # it the HM manual is built on every darwin-rebuild.
  manual.manpages.enable = false;

  home.stateVersion = "26.05";

  home.file = {
    ".hushlogin".source = link "tools/zsh/.hushlogin";
    # See loginItemConfigs for AeroSpace and Leader Key. Leave known_hosts to SSH.
    # Keep the SSH config macOS-only: Linux clients may reject Apple options or unknown algorithms.
    ".ssh/config".source = link "private/ssh/config";
    # Link the directory so SSH's Include glob picks up new files.
    ".ssh/config.d".source = link "private/ssh/config.d";
    # rbw reads from Library on macOS, regardless of XDG_CONFIG_HOME.
    "Library/Application Support/rbw/config.json".source = link "private/rbw/config.json";
    # Routes reference private network endpoints and this Mac's Ardia profile IDs.
    "Library/Application Support/com.ardia.browser/air-traffic.json".source =
      link "private/ardia/air-traffic.json";
    "Library/Application Support/Cursor/User/settings.json".source = link "tools/vscode/settings.json";
    "Library/Application Support/Cursor/User/keybindings.json".source =
      link "tools/vscode/keybindings.json";
    "Library/Application Support/Code/User/settings.json".source = link "tools/vscode/settings.json";
    "Library/Application Support/Code/User/keybindings.json".source =
      link "tools/vscode/keybindings.json";
  };

  xdg.configFile = {
    "ardia/config.json".source = link "tools/ardia/config.json";
    "ghostty/config".source = link "tools/ghostty/config";
  };

  home.activation = {
    # Link directly to the clone: AeroSpace and Leader Key can start before /nix mounts
    # and otherwise fall back to their defaults when store-backed links dangle.
    loginItemConfigs = after ''
      run ln -sfn "${dotfiles}/tools/aerospace/.aerospace.toml" \
        "$HOME/.aerospace.toml"
      run mkdir -p "$HOME/Library/Application Support/Leader Key"
      run ln -sfn "${dotfiles}/tools/leader-key/config.json" \
        "$HOME/Library/Application Support/Leader Key/config.json"
    '';

    # NOTE: trust.json is a direct symlink too — brew writes into the trust
    # store and refuses a target in /nix/store ("insecure trust store: target
    # directory not owned by the current user"), which fails brew bundle inside
    # the activation. Both paths are needed: ~/.config/homebrew for an
    # interactive shell, ~/.homebrew for brew bundle under darwin-rebuild, where
    # sudo keeps only PATH.
    homebrewTrust = after ''
      run mkdir -p "$HOME/.homebrew" "$HOME/.config/homebrew"
      run ln -sfn "${dotfiles}/tools/homebrew/trust.json" "$HOME/.homebrew/trust.json"
      run ln -sfn "${dotfiles}/tools/homebrew/trust.json" "$HOME/.config/homebrew/trust.json"
    '';

    # ControlMaster in private/ssh/config keeps its multiplex sockets here.
    # macOS only — containers get no ssh config and no multiplexing.
    sshSockets = after ''
      run mkdir -p "$HOME/.ssh/sockets"
    '';

    # Karabiner updates its config by replacing the file, so deploy a real copy.
    karabinerConfig = after ''
      karabinerDir="$HOME/.config/karabiner"
      karabinerSrc="${dotfiles}/tools/karabiner/karabiner.json"
      karabinerDst="$karabinerDir/karabiner.json"
      if ! /usr/bin/cmp -s "$karabinerSrc" "$karabinerDst"; then
        run mkdir -p -m 700 "$karabinerDir"
        if [ -f "$karabinerDst" ] && [ ! -e "$karabinerDst.before-dotfiles" ]; then
          run cp -p "$karabinerDst" "$karabinerDst.before-dotfiles"
        fi
        run /usr/bin/install -S -m 600 "$karabinerSrc" "$karabinerDst"
      fi
    '';

    # Text Input Sources rejects symlinked bundles; the assets submodule may be absent.
    installKeyboardLayout = beforeReport ''
      SRC="${dotfiles}/assets/keymap/Graphite.bundle"
      DEST="$HOME/Library/Keyboard Layouts/Graphite.bundle"
      if [ -d "$SRC" ]; then
        if ! ${pkgs.diffutils}/bin/diff -rq "$SRC" "$DEST" >/dev/null 2>&1; then
          run mkdir -p "$HOME/Library/Keyboard Layouts"
          run cp -R "$SRC/." "$DEST/"
        fi
      else
        ${warn "раскладка Graphite не установлена (сабмодуль assets/ не инициализирован)"}
      fi
    '';

    # devpod is installed by the homebrew step of nix-darwin's activation, which
    # runs BEFORE home-manager's, so the binary already exists on the first
    # pass. apply.sh skips everything without the devpod CLI and does not treat
    # an unreachable ssh provider as a failure.
    setupDevpod = beforeReport ''
      PATH="${hookPath}:$PATH" run "${dotfiles}/tools/devpod/apply.sh" \
        || ${warn "devpod apply failed"}
    '';

    # apply.sh skips everything without the orb CLI (a fresh machine where
    # OrbStack has never started, or a VM without nested virtualisation).
    applyOrbstack = beforeReport ''
      PATH="${hookPath}:$PATH" run "${dotfiles}/tools/orbstack/apply.sh" \
        || ${warn "orbstack apply failed"}
    '';
  };
}
