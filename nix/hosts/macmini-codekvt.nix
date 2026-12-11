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

  home-manager.users.cosmdandy =
    { lib, ... }:
    {
      home.activation.keyboardShortcuts =
        let
          disabledShortcut = parameters: ''
            <dict><key>enabled</key><false/><key>value</key><dict>
              <key>type</key><string>standard</string><key>parameters</key>
              <array>${lib.concatMapStrings (value: "<integer>${toString value}</integer>") parameters}</array>
            </dict></dict>
          '';
        in
        lib.hm.dag.entryAfter [ "linkGeneration" ] ''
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
    };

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
