{
  config,
  lib,
  osConfig,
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
  home.file = {
    ".hushlogin".source = link "tools/zsh/.hushlogin";
    ".claude/CLAUDE.md".source = link "tools/claude/CLAUDE.md";
    ".claude/settings.json".source = link "tools/claude/settings.json";
    ".claude/keybindings.json".source = link "tools/claude/keybindings.json";
    # See loginItemConfigs for AeroSpace and Leader Key. Leave known_hosts to SSH.
    # Keep the SSH config macOS-only: Linux clients may reject Apple options or unknown algorithms.
    ".ssh/config".source = link "private/ssh/config";
    # Link the directory so SSH's Include glob picks up new files.
    ".ssh/config.d".source = link "private/ssh/config.d";
    # rbw reads from Library on macOS, regardless of XDG_CONFIG_HOME.
    "Library/Application Support/rbw/config.json".source = link "private/rbw/config.json";
    "Library/Application Support/Cursor/User/settings.json".source = link "tools/vscode/settings.json";
    "Library/Application Support/Cursor/User/keybindings.json".source =
      link "tools/vscode/keybindings.json";
    "Library/Application Support/Code/User/settings.json".source = link "tools/vscode/settings.json";
    "Library/Application Support/Code/User/keybindings.json".source =
      link "tools/vscode/keybindings.json";
  };

  xdg.configFile = {
    "ardia/config.json".source = link "tools/ardia/config.json";
    "rex/init.lua".source = link "tools/rex/init.lua";
  };

  home.activation = {
    keyboardShortcuts =
      let
        disabledShortcut = parameters: ''
          <dict><key>enabled</key><false/><key>value</key><dict>
            <key>type</key><string>standard</string><key>parameters</key>
            <array>${lib.concatMapStrings (value: "<integer>${toString value}</integer>") parameters}</array>
          </dict></dict>
        '';
      in
      after ''
        run /usr/bin/defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add \
          52 '${
            disabledShortcut [
              100
              2
              1572864
            ]
          }' \
          59 '${
            disabledShortcut [
              65535
              96
              9437184
            ]
          }' \
          60 '${
            disabledShortcut [
              32
              49
              262144
            ]
          }'
      '';

    piGatewayExtension = beforeReport ''
      gatewaySrc="${dotfiles}/private/devpod/pi-ws/gateway-models.ts"
      gatewayDst="$HOME/.pi/agent/extensions/gateway-models.ts"
      if [ -f "$gatewayDst" ] && [ ! -L "$gatewayDst" ]; then
        if [ -s "$gatewaySrc" ] && [ -f "$gatewaySrc" ] && [ ! -L "$gatewaySrc" ]; then
          run /usr/bin/install -CS -m 600 "$gatewaySrc" "$gatewayDst"
        elif [ -z "''${DRY_RUN:-}" ]; then
          ${warn "Pi Gateway: extension source unavailable; keeping installed version"}
        fi
      fi
    '';

    rexPreferences = after ''
      run /usr/bin/swift ${../../tools/rex}/apply.swift com.superlogical.rex
    '';

    # Link directly to the clone: AeroSpace and Leader Key can start before /nix mounts
    # and otherwise fall back to their defaults when store-backed links dangle.
    loginItemConfigs = after ''
      run ln -sfn "${dotfiles}/tools/aerospace/.aerospace.toml" \
        "$HOME/.aerospace.toml"
      run mkdir -p "$HOME/Library/Application Support/Leader Key"
      run ln -sfn "${dotfiles}/tools/leader-key/config.json" \
        "$HOME/Library/Application Support/Leader Key/config.json"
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
      fi
      layoutArgs=()
      if [ ! -L "$DEST" ] && [ -f "$DEST/Contents/Resources/Russian.keylayout" ] &&
        [ "$(/usr/bin/plutil -extract KLInfo_Russian.TISInputSourceID raw "$DEST/Contents/Info.plist" 2>/dev/null)" = 'org.sil.ukelele.keyboardlayout.graphitenew.russian' ]; then
        layoutArgs+=(--graphite)
      elif [ -z "''${DRY_RUN:-}" ]; then
        ${warn "не найдена установленная раскладка Graphite; проверьте сабмодуль assets/"}
      fi
      run ${pkgs.python3}/bin/python3 ${../../tools/karabiner/enable-layouts.py} "''${layoutArgs[@]}" ${
        lib.optionalString (osConfig.networking.hostName == "macbook-cosmdandy") "--apple-russian"
      }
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
