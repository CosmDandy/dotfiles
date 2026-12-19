{
  config,
  lib,
  pkgs,
  piTools,
  ...
}:
let
  dotfiles = "${config.home.homeDirectory}/${
    if pkgs.stdenv.hostPlatform.isDarwin then ".dotfiles" else "dotfiles"
  }";
  link = path: config.lib.file.mkOutOfStoreSymlink "${dotfiles}/${path}";
  skills = [
    "ops-metal"
    "ops-net"
    "ops-remote"
    "ops-vm"
  ];
  skillFiles = lib.genAttrs (map (name: ".pi/agent/skills/${name}") skills) (path: {
    source = link "tools/pi/skills/${baseNameOf path}";
  });
  mcpPath = lib.makeBinPath [
    pkgs.coreutils
    pkgs.jq
  ];
  piLauncher = pkgs.writeShellScript "pi" ''
    if [[ "''${TERM_PROGRAM:-}" == rex ]]; then
      export PI_CLIPBOARD_OSC52=1
    fi
    exec ${piTools.agent}/bin/pi "$@"
  '';
  liveLauncher = pkgs.writeShellScript "pi-live" ''
    export PI_LIVE_BIN=${piLauncher}
    export PI_LIVE_PYTHON=${pkgs.python3}/bin/python3
    exec ${pkgs.bash}/bin/bash "${dotfiles}/tools/pi/live/pi-live" "$@"
  '';
  gatewaySetup = pkgs.writeShellScriptBin "pi-gateway-setup" ''
    script="${dotfiles}/private/devpod/pi-ws/install-mac"
    if [ ! -f "$script" ]; then
      printf 'Pi gateway setup requires the private dotfiles submodule.\n' >&2
      exit 1
    fi
    export PATH=${
      lib.makeBinPath [
        pkgs.coreutils
        pkgs.jq
        pkgs.nodejs_24
        pkgs.rbw
        piTools.agent
      ]
    }:$PATH
    exec ${pkgs.bash}/bin/bash "$script" "$@"
  '';
in
{
  home.packages =
    if pkgs.stdenv.hostPlatform.isDarwin then
      [ gatewaySetup ]
    else
      [
        piTools.agent
        piTools.statusline
      ];

  home.file = {
    # Replace the managed-installer shim, which otherwise shadows the Nix package.
    ".local/bin/pi".source = piLauncher;
    ".local/bin/pi-live".source = liveLauncher;
    ".pi/agent/AGENTS.md".source = link "tools/pi/AGENTS.md";
    ".pi/agent/keybindings.json".source = link "tools/pi/keybindings.json";
    ".pi/agent/extensions/solarized-status.ts".source = link "tools/pi/extensions/solarized-status.ts";
    ".pi/agent/extensions/compaction.ts".source = link "tools/pi/extensions/compaction.ts";
    ".pi/agent/extensions/compact-tools.ts".source = link "tools/pi/extensions/compact-tools.ts";
    ".pi/agent/extensions/bash-batch.ts".source = link "tools/pi/extensions/bash-batch.ts";
    ".pi/agent/extensions/work-mode.ts".source = link "tools/pi/extensions/work-mode.ts";
    ".pi/agent/subagent-package".source = "${piTools.subagents}/lib/node_modules";
    ".pi/agent/agents".source = link "tools/pi/agents";
    ".pi/agent/extensions/subagent/config.json".source = link "tools/pi/subagents/config.json";
    ".pi/agent/extensions/codex-web-search.ts".source = link "tools/pi/extensions/codex-web-search.ts";
    ".pi/agent/extensions/session-auto-title.ts".source =
      link "tools/pi/extensions/session-auto-title.ts";
    ".pi/agent/prompts/c.md".source = link "tools/pi/prompts/c.md";
    ".pi/agent/prompts/c-ph.md".source = link "tools/pi/prompts/c-ph.md";
    ".pi/agent/prompts/c-ph-pr.md".source = link "tools/pi/prompts/c-ph-pr.md";
    ".pi/agent/prompts/main.md".source = link "tools/pi/prompts/main.md";
    ".pi/agent/prompts/main-all.md".source = link "tools/pi/prompts/main-all.md";
    ".pi/agent/prompts/recap.md".source = link "tools/pi/prompts/recap.md";
    ".pi/agent/themes/solarized-dark.json".source = link "tools/pi/themes/solarized-dark.json";
    ".pi/agent/themes/solarized-light.json".source = link "tools/pi/themes/solarized-light.json";
    ".pi/agent/bin/solarized-statusline".source = "${piTools.statusline}/bin/pi-statusline";
  }
  // skillFiles
  // lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
    ".pi/agent/extensions/session-retention.ts".source =
      link "tools/pi/extensions/session-retention.ts";
  };

  home.activation.piMcp = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
    run ${pkgs.coreutils}/bin/env PATH=${mcpPath} \
      ${pkgs.bash}/bin/bash "${dotfiles}/tools/pi/install-mcp.sh" \
      "${dotfiles}/tools/pi/mcp.json" "$HOME/.pi/agent/mcp.json"
  '';

  home.activation.piSettings = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
    # Remove only legacy Pi links, never Claude's skills or independent user files.
    for name in commit compliance performance skill-tester spec ux c-brag c-call c-daylog c-log knowledge lab; do
      path="$HOME/.pi/agent/skills/$name"
      if [ -L "$path" ]; then
        target="$(${pkgs.coreutils}/bin/readlink "$path")"
        case "$target" in
          "$HOME/.claude/skills/$name"|"${dotfiles}/tools/claude/custom/skills/$name"|/nix/store/*-home-manager-files/.pi/agent/skills/"$name")
            run ${pkgs.coreutils}/bin/rm "$path"
            ;;
        esac
      fi
    done
    if [ ! -e "$HOME/.pi/agent/settings.json" ]; then
      run ${pkgs.coreutils}/bin/install -m 0600 \
        "${dotfiles}/tools/pi/settings.json" "$HOME/.pi/agent/settings.json"
    else
      run ${pkgs.coreutils}/bin/env PATH=${mcpPath} \
        ${pkgs.bash}/bin/bash "${dotfiles}/tools/pi/install-subagents-settings.sh" \
        "${dotfiles}/tools/pi/settings.json" "$HOME/.pi/agent/settings.json" \
        "$HOME/.pi/agent/models.json"
    fi
  '';
}
