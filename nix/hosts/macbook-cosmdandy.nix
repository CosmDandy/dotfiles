{ lib, ... }:
let
  cpuCores = 8;
  memoryGiB = 8;

  # NOTE: parallelism is computed from the hardware declared for this host, never
  # left at the default — `max-jobs = auto` with `cores = 0` put 8 cores into
  # swap (2026-08-09).
  nixMaxJobs = lib.max 1 (lib.min (cpuCores / 2) ((memoryGiB - 2) / 3));
  nixBuildCores = lib.max 1 (cpuCores / nixMaxJobs);
in
{
  imports = [ (import ../macos-desktop.nix { inherit nixMaxJobs nixBuildCores; }) ];
  nixpkgs.hostPlatform = "aarch64-darwin";
  system.primaryUser = "cosmdandy";

  homebrew = {
    # Bundle trusts fully qualified casks (Ardia and AeroSpace), not their entire taps.
    casks = [
      # with password
      "karabiner-elements"
      "microsoft-teams"
      "openvpn-connect"
      # amneziavpn
      # "secretive"
      "orbstack"
      "leader-key"
      # Browsers
      "ardia-browser/tap/ardia"
      # "netnewswire"
      # Development
      "ghostty"
      "rex-app"
      # "cursor"
      # "visual-studio-code"
      "devpod"
      "postico"
      "utm"
      # AI
      "chatgpt"
      # "lm-studio"
      # Productivity
      "obsidian"
      # "timing"
      "raycast"
      # Communication
      "telegram"
      # System utilities
      "onyx"
      "betterdisplay"
      # "jordanbaird-ice"
      "flux-app"
      # Window manager
      "nikitabobko/tap/aerospace"
      "spokenly"
      # Keep Logi Options+ in bootstrap/macos-extra.sh: its installer can hang outside a GUI session.
      "tailscale-app"
      "amneziavpn"
      # "transmission"
      # "iina"
      "yandextelemost"
      "horos"
    ];
    brews = [
      # NOTE: required by masApps below — brew bundle refuses `mas "…"` lines
      # without it and takes the whole activation down.
      "mas"
    ];
    # NOTE: mas installs only what is already attached to the Apple ID — the one
    # manual step on a fresh machine.
    masApps = {
      "Happ" = 6504287215;
    };
    taps = [
      "ardia-browser/tap"
      "nikitabobko/tap"
    ];
  };

  system.activationScripts.postActivation.text = lib.mkAfter ''
    pmset -b sleep 1 displaysleep 2 lowpowermode 1
  '';

  # Reattach tmux sessions to Aqua so sudo can display its Touch ID prompt.
  security.pam.services.sudo_local = {
    touchIdAuth = true;
    reattach = true;
  };

  home-manager.users.cosmdandy =
    {
      config,
      lib,
      pkgs,
      ...
    }:
    {
      home.activation.finderViews = lib.hm.dag.entryBetween [ "reportWarnings" ] [ "linkGeneration" ] ''
        run ${pkgs.python3.withPackages (ps: [ ps.ds-store ])}/bin/python ${../../tools/finder/views.py} \
          || ${
            (import ../home/warn.nix { inherit config; }).mk
              "Finder view settings were not applied; see the error above"
          }
      '';

      # Routes reference private network endpoints and this Mac's Ardia profile IDs.
      home.file."Library/Application Support/com.ardia.browser/air-traffic.json".source =
        config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.dotfiles/private/ardia/air-traffic.json";
    };
}
