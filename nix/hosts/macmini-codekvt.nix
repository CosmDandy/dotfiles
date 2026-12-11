{
  imports = [
    (import ../macos-desktop.nix {
      nixMaxJobs = 1;
      nixBuildCores = 2;
    })
  ];
  nixpkgs.hostPlatform = "aarch64-darwin";
  system.primaryUser = "cosmdandy";
  power.restartAfterPowerFailure = true;

  homebrew = {
    casks = [
      "karabiner-elements"
      "microsoft-teams"
      "openvpn-connect"
      "orbstack"
      "leader-key"
      "ardia-browser/tap/ardia"
      "ghostty"
      "rex-app"
      "devpod"
      "postico"
      "utm"
      "chatgpt"
      "obsidian"
      "raycast"
      "telegram"
      "onyx"
      "betterdisplay"
      "flux-app"
      "nikitabobko/tap/aerospace"
      "spokenly"
      "tailscale-app"
      "amneziavpn"
      "yandextelemost"
      "horos"
    ];
    brews = [
      "mas"
    ];
    masApps = {
      "Happ" = 6504287215;
    };
    taps = [
      "ardia-browser/tap"
      "nikitabobko/tap"
    ];
  };
}
