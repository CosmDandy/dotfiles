{
  config,
  lib,
  pkgs,
  user,
  hostname,
  cpuCores,
  memoryGiB,
  claudeTools,
  piTools,
  atuinPackage,
  ...
}:

let
  giB = n: toString (n * 1024 * 1024 * 1024);

  # NOTE: parallelism is computed from the hardware declared in flake.nix, never
  # left at the default — `max-jobs = auto` with `cores = 0` put 8 cores into
  # swap (2026-08-09).
  nixMaxJobs = lib.max 1 (lib.min (cpuCores / 2) ((memoryGiB - 2) / 3));
  nixBuildCores = lib.max 1 (cpuCores / nixMaxJobs);

  # launchd scripts live in the store, not in the working copy: a generation
  # rollback must move the script together with its plist.
  # NOTE: writeShellScriptBin, not writeShellApplication — the latter forces
  # `set -euo pipefail`, and these scripts parse exit codes by hand on purpose.
  # DISABLED 2026-11-18 (restic backup is not used for now): to re-enable, uncomment this
  # block, the `restic` package and the `backup` / `backup-check` agents below.
  # backupScript = pkgs.writeShellScriptBin "backup" (
  #   builtins.readFile ../../automation/backup/backup.sh
  # );
  # # NOTE: the manifest is its own store path passed in by env var.
  # # writeShellScriptBin creates exactly one file, so "next to the script" does
  # # not exist in the store.
  # backupManifest = ../../automation/backup/manifest.conf;
  # backupCheckScript = pkgs.writeShellScriptBin "backup-check" (
  #   builtins.readFile ../../automation/backup/backup-check.sh
  # );
  cleanupMacScript = pkgs.writeShellScriptBin "cleanup-mac" (
    builtins.readFile ../../automation/launchd/scripts/cleanup-mac.sh
  );
  orphanCheckScript = pkgs.writeShellScriptBin "orphan-check" (
    builtins.readFile ../../automation/launchd/scripts/orphan-check.sh
  );
  knowledgeAutopullScript = pkgs.writeShellScriptBin "knowledge-autopull" (
    builtins.readFile ../../automation/launchd/scripts/knowledge-autopull.sh
  );
  waitNixReloadScript = pkgs.writeShellScriptBin "wait-nix-reload" (
    builtins.readFile ../../automation/launchd/scripts/wait-nix-reload.sh
  );
  sshDevpodAgentScript = pkgs.writeShellScriptBin "ssh-devpod-agent" (
    builtins.readFile ../../automation/launchd/scripts/ssh-devpod-agent.sh
  );
  sshSignKeyScript = pkgs.writeShellScriptBin "ssh-sign-key" (
    builtins.readFile ../../automation/launchd/scripts/ssh-sign-key.sh
  );
  claudeIsolationScript = pkgs.writeShellScriptBin "claude-isolation" (
    builtins.readFile ../../automation/launchd/scripts/claude-isolation.sh
  );
  claudeIsolationDns = ../../automation/launchd/scripts/claude-isolation-dns.py;

  # Disable background Claude Code updates on macOS: changing the versioned binary path
  # can trigger new TCC prompts. Managed settings also cover launchd jobs that bypass zsh;
  # leave shared container settings untouched and update explicitly with upd.
  claudeManagedSettings = pkgs.writeText "claude-managed-settings.json" (
    builtins.toJSON { env.DISABLE_AUTOUPDATER = "1"; }
  );

  # Use /bin/bash for early launchd jobs: the encrypted /nix volume may mount after launchd
  # tries to spawn them, and KeepAlive alone does not reliably recover from that failure.
  # Check the mount table, not directory existence: synthetic.conf creates /nix before it is mounted.
  awaitNix = program: [
    "/bin/bash"
    "-c"
    "until /sbin/mount | grep -q ' on /nix ('; do sleep 1; done; exec ${program}"
  ];
in
{
  # Determinate manages the Nix daemon; set its options in nix.custom.conf below.
  nix.enable = false;

  # Homebrew
  homebrew = {
    enable = true;
    onActivation = {
      # autoUpdate/upgrade off: otherwise one commit gives different results on
      # different days and `--rollback` cannot roll casks back. Updates go
      # through upd. Remove undeclared casks without running their zap steps.
      autoUpdate = false;
      cleanup = "uninstall";
      upgrade = false;
      # Use the same writable trust store as the login shell.
      extraEnv.XDG_CONFIG_HOME = "${config.users.users.${user}.home}/.config";
    };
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
      # Keep Logi Options+ in platform/macos/install-extra.sh: its installer can hang outside a GUI session.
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

  # Migrate checkout-backed trust stores as their owner before Bundle tries to write through a dangling link.
  system.activationScripts.homebrew.text = lib.mkBefore ''
    sudo --set-home --user=${user} /bin/sh -eu <<'MIGRATE_BREW_TRUST'
    legacy="$HOME/.dotfiles/tools/homebrew/trust.json"
    for store in "$HOME/.config/homebrew/trust.json" "$HOME/.homebrew/trust.json"; do
      [ -L "$store" ] && [ "$(readlink "$store")" = "$legacy" ] || continue
      if [ -e "$legacy" ]; then
        tmp=$(mktemp "$store.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        cat "$legacy" > "$tmp"
        mv -f "$tmp" "$store"
      else
        rm "$store"
      fi
    done
    MIGRATE_BREW_TRUST
  '';

  # Remove cached cask archives but keep version directories, which Homebrew uses to track installs.
  system.activationScripts.postActivation.text = ''
    find /opt/homebrew/Caskroom -maxdepth 3 -type f \
      \( -name '*.pkg' -o -name '*.dmg' -o -name '*.zip' \) -delete 2>/dev/null || true

    # NOTE: pmset, not power.sleep — the latter goes through systemsetup and
    # cannot split AC from battery. On AC the system never idle-sleeps so
    # background agents keep running; a blanked display plus
    # screensaver.askForPassword = a locked Mac.
    pmset -c sleep 0 displaysleep 8
    pmset -b sleep 1 displaysleep 2 lowpowermode 1

    # NOTE: a copy, not a symlink into the store — /nix mounts seconds after login
    # items start, and a claude launched in that window would read a dangling link
    # and quietly fall back to auto-updating.
    install -d -m 0755 "/Library/Application Support/ClaudeCode"
    install -m 0644 ${claudeManagedSettings} "/Library/Application Support/ClaudeCode/managed-settings.json"
  '';

  # Unattended agents must survive a kernel panic. restartAfterPowerFailure is
  # unsupported on Apple Silicon laptops.
  power.restartAfterFreeze = true;

  environment.systemPackages = with pkgs; [
    nodejs_24 # explicit major: hooks.nix pins the same one
    # Keep Python for Mason tools and Go for jsonnet-language-server.
    # The rest of the Go development toolchain lives in the Linux devops profile.
    python3
    go
    # Go hooks from this flake; tools/claude/cli/wrapper.sh finds claude-cli on
    # PATH through this (see home/default.nix for the Linux side).
    claudeTools.guard
    claudeTools.cli
    piTools.agent
    piTools.statusline
    uv
    luarocks # for mason (luacheck); brings its own lua
    eza
    fd
    ripgrep
    fzf # interactive pickers: dpkey, kubectx/kubens
    claudeIsolationScript # `claude-isolation off|on|status` from the shell
    ipmitool # BMC access: power, SOL console, sensors
    arp-scan # answers even from hosts with every port closed; needs root and own L2 segment
    unzip
    curl
    jq
    starship
    neovim
    tree-sitter # CLI used by nvim-treesitter (main) to compile parsers
    tmux
    # macOS's tmux-256color entry lacks shifted-key capabilities. Install the complete entry
    # without building every terminfo package.
    tmux.terminfo
    # The shared tmux config enables prefix+f only if tmux-thumbs is installed.
    tmuxPlugins.tmux-thumbs
    atuinPackage
    btop
    git
    gh
    glab
    lazygit
    delta # diff renderer for lazygit
    lazydocker
    lima # declarative Linux VMs (PXE bench)
    gdu
    gitleaks
    # restic # automation/backup/backup.sh (disabled, see the backup block above)
    direnv
    nix-direnv
    rbw
    pinentry_mac
    sops
    age
    # The Claude lint hook checks the shell PATH, not Mason's bin directory, and skips missing tools.
    yamllint
    shellcheck
    ansible-lint
    nil # LSP for this very file
    nixfmt # official formatter (RFC 166), called by rules and CI
    statix # anti-patterns
    deadnix # unused args and let-bindings
    yt-dlp
    ffmpeg
    syntax-highlight
  ];

  system = {
    stateVersion = 6;
    primaryUser = user;
  };

  # Launchd agents, applied by darwin-rebuild switch. nix-darwin labels them
  # org.nixos.*.
  launchd.user.agents = {
    # DISABLED 2026-11-18, see the backup block at the top. To re-enable: uncomment both agents,
    # run `darwin-rebuild switch`, then `launchctl enable gui/$(id -u)/org.nixos.backup` and
    # `.../org.nixos.backup-check` (they were disabled by hand and that override survives a switch).
    #
    # # NOTE: 13:00, not at night — the laptop sleeps, and launchd does not catch
    # # up a missed calendar run the way systemd's Persistent=true does.
    # backup.serviceConfig = {
    #   ProgramArguments = [ "${backupScript}/bin/backup" ];
    #   EnvironmentVariables.BACKUP_MANIFEST_FILE = "${backupManifest}";
    #   StartCalendarInterval = [
    #     {
    #       Hour = 13;
    #       Minute = 0;
    #     }
    #   ];
    #   RunAtLoad = false;
    #   LowPriorityIO = true;
    #   Nice = 5;
    #   # NOTE: Library/Logs, not /tmp — macOS wipes /tmp on reboot and incident
    #   # logs disappeared before anyone read them.
    #   StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/backup.log";
    #   StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/backup.log";
    # };
    #
    # # NOTE: a separate agent, not a tail of backup.sh — a script can report that
    # # it failed, but not that it was never started, and that is the typical
    # # failure.
    # backup-check.serviceConfig = {
    #   ProgramArguments = [
    #     "${backupCheckScript}/bin/backup-check"
    #     "--quiet"
    #   ];
    #   StartCalendarInterval = [
    #     {
    #       Hour = 15;
    #       Minute = 0;
    #     }
    #   ];
    #   RunAtLoad = false;
    #   LowPriorityIO = true;
    #   Nice = 5;
    #   StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/backup-check.log";
    #   StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/backup-check.log";
    # };

    cleanup-mac.serviceConfig = {
      ProgramArguments = [ "${cleanupMacScript}/bin/cleanup-mac" ];
      StartCalendarInterval = [
        {
          Weekday = 0;
          Hour = 12;
          Minute = 0;
        }
      ];
      RunAtLoad = false;
      StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/cleanup-mac.log";
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/cleanup-mac.log";
    };

    # Report-only: dangling references to software that is gone. An hour after
    # cleanup-mac so the two do not compete for disk and Spotlight.
    orphan-check.serviceConfig = {
      ProgramArguments = [
        "${orphanCheckScript}/bin/orphan-check"
        "--quiet"
      ];
      StartCalendarInterval = [
        {
          Weekday = 0;
          Hour = 13;
          Minute = 0;
        }
      ];
      RunAtLoad = false;
      StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/orphan-check.log";
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/orphan-check.log";
    };

    knowledge-autopull.serviceConfig = {
      ProgramArguments = [ "${knowledgeAutopullScript}/bin/knowledge-autopull" ];
      StartInterval = 300;
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/knowledge-autopull.log";
    };

    # Direct config links prevent the login race; reload AeroSpace after /nix mounts as a fallback.
    # Include /opt/homebrew/bin in the launchd PATH for the cask's CLI.
    wait-nix-reload.serviceConfig = {
      ProgramArguments = awaitNix "${waitNixReloadScript}/bin/wait-nix-reload";
      EnvironmentVariables = {
        PATH = "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";
      };
      RunAtLoad = true;
      StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/wait-nix-reload.log";
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/wait-nix-reload.log";
    };

    # A dedicated ssh-agent for dev containers, narrowing what `IdentityAgent`
    # in the `Host *.devpod` block forwards. Details in the script's own header.
    # NOTE: KeepAlive is on because the agent runs with -D and the script waits
    # on it — process exit means the agent died and the keys must be reloaded.
    ssh-devpod-agent.serviceConfig = {
      ProgramArguments = awaitNix "${sshDevpodAgentScript}/bin/ssh-devpod-agent";
      EnvironmentVariables = {
        PATH = "/run/current-system/sw/bin:/usr/local/bin:/usr/bin:/bin";
      };
      RunAtLoad = true;
      KeepAlive = true;
      StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/ssh-devpod-agent.log";
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/ssh-devpod-agent.log";
    };

    # Git's `key::` signing key needs the private half loaded into the SSH agent after login.
    ssh-sign-key.serviceConfig = {
      ProgramArguments = awaitNix "${sshSignKeyScript}/bin/ssh-sign-key";
      EnvironmentVariables = {
        PATH = "/run/current-system/sw/bin:/usr/local/bin:/usr/bin:/bin";
      };
      RunAtLoad = true;
      KeepAlive = false;
      StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/ssh-sign-key.log";
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/ssh-sign-key.log";
    };

    # Poll rather than reacting to individual writes while anarlog may still be writing.
    # Run from the clone because summarize-meeting.py reads prompt.md beside itself.
    meeting-summary.serviceConfig = {
      ProgramArguments = [
        "/Users/${config.system.primaryUser}/.dotfiles/automation/meeting/summarize-meeting.py"
        "--save-to"
        "/Users/${config.system.primaryUser}/Recordings/calls"
      ];
      EnvironmentVariables = {
        PATH = "/run/current-system/sw/bin:/Users/${config.system.primaryUser}/.local/bin:/usr/bin:/bin";
      };
      StartInterval = 900;
      RunAtLoad = false;
      StandardOutPath = "/Users/${config.system.primaryUser}/Library/Logs/meeting-summary.log";
      StandardErrorPath = "/Users/${config.system.primaryUser}/Library/Logs/meeting-summary.log";
    };
  };

  # Root daemons: pf and /etc/resolver need root. Claude is reachable only through
  # the Happ tunnel; details in the script header. `claude-isolation off` is the
  # emergency valve.
  # NOTE: both go through awaitNix — /nix mounts late, so until then there is no
  # isolation; the daemons start the moment the volume appears.
  launchd.daemons = {
    claude-isolation.serviceConfig = {
      ProgramArguments = awaitNix "${claudeIsolationScript}/bin/claude-isolation";
      EnvironmentVariables = {
        PATH = "/run/current-system/sw/bin:/usr/sbin:/usr/bin:/bin:/sbin";
      };
      RunAtLoad = true;
      KeepAlive = true;
      StandardOutPath = "/var/log/claude-isolation.log";
      StandardErrorPath = "/var/log/claude-isolation.log";
    };

    claude-isolation-dns.serviceConfig = {
      ProgramArguments = awaitNix "${pkgs.python3}/bin/python3 ${claudeIsolationDns}";
      RunAtLoad = true;
      KeepAlive = true;
      StandardOutPath = "/var/log/claude-isolation.log";
      StandardErrorPath = "/var/log/claude-isolation.log";
    };
  };

  fonts.packages = with pkgs; [
    nerd-fonts.jetbrains-mono
    nerd-fonts.fira-code
  ];

  programs = {
    zsh = {
      enable = true;
      enableCompletion = true;
    };
  };

  # Reattach tmux sessions to Aqua so sudo can display its Touch ID prompt.
  security.pam.services.sudo_local = {
    touchIdAuth = true;
    reattach = true;
  };

  documentation = {
    enable = false;
    doc.enable = false;
    info.enable = false;
    man.enable = true;
  };

  environment = {
    # NOTE: nix daemon settings go here, not into `nix.settings` — that option
    # does not exist with nix.enable = false. Determinate rewrites
    # /etc/nix/nix.conf but includes this file and never touches it.
    etc."nix/nix.custom.conf".text = ''
      # From cpuCores/memoryGiB in flake.nix: ${toString nixMaxJobs} jobs × ${toString nixBuildCores} cores.
      max-jobs = ${toString nixMaxJobs}
      cores = ${toString nixBuildCores}

      # Applies to newly added paths only; `nix store optimise` handles what is
      # already there.
      auto-optimise-store = true

      # Insurance against filling the disk mid-build.
      # NOTE: max-free must be explicit — the default is infinite, so a
      # triggered GC would sweep everything not under a GC root instead of just
      # enough.
      min-free = ${giB 1}
      max-free = ${giB 3}
    '';

    variables = {
      # CLI links follow the same default browser as other macOS apps.
      BROWSER = "/usr/bin/open";
      LANG = "en_US.UTF-8";
      LC_ALL = "en_US.UTF-8";
      HOMEBREW_NO_ANALYTICS = "1";
      HOMEBREW_NO_ENV_HINTS = "1";
    };
  };

  users.users.${config.system.primaryUser} = {
    name = config.system.primaryUser;
    home = "/Users/${config.system.primaryUser}";
    shell = pkgs.zsh;
  };

  networking = {
    hostName = hostname;
    localHostName = hostname;

    # Limit exposure on untrusted networks without blocking AirDrop, Handoff or LAN access to dev servers.
    applicationFirewall = {
      enable = true;
      blockAllIncoming = false;
      allowSigned = true; # Apple system services
      allowSignedApp = true; # signed third-party (ghostty, orbstack)
      enableStealthMode = true; # invisible to a scanner: no ping, no closed-port probes
    };
  };

  system.defaults = {
    # The render service reads the user plist, not the app's sandbox container.
    CustomUserPreferences."~${config.system.primaryUser}/Library/Preferences/org.sbarex.SourceCodeSyntaxHighlight" =
      {
        format = "html";
        theme-dark = "solarized-dark";
        theme-light = "solarized-light";
        about = false;
      };
    dock = {
      autohide = true;
      autohide-delay = 0.0;
      autohide-time-modifier = 0.2;
      tilesize = 56;
      expose-group-apps = true;
      show-recents = false;
      minimize-to-application = true;
      static-only = false;
      show-process-indicators = true;
      wvous-tl-corner = 1;
      wvous-tr-corner = 1;
      wvous-bl-corner = 1;
      wvous-br-corner = 1;
      # An empty list clears pinned apps; omitting it leaves them unmanaged.
      persistent-apps = [ ];
      persistent-others = [
        {
          folder = {
            path = "/Users/${config.system.primaryUser}/Downloads";
            displayas = "stack";
            showas = "fan";
            arrangement = "date-added";
          };
        }
      ];
    };
    finder = {
      AppleShowAllExtensions = false;
      FXDefaultSearchScope = "SCcf";
      ShowPathbar = true;
      ShowStatusBar = true;
      FXEnableExtensionChangeWarning = true;
      FXPreferredViewStyle = "clmv";
      FXRemoveOldTrashItems = true;
      _FXSortFoldersFirst = true;
      _FXSortFoldersFirstOnDesktop = true;
      NewWindowTarget = "Home";
    };
    NSGlobalDomain = {
      _HIHideMenuBar = true;
      AppleInterfaceStyleSwitchesAutomatically = true;
      KeyRepeat = 2;
      InitialKeyRepeat = 10;
      NSDocumentSaveNewDocumentsToCloud = false;
      NSTableViewDefaultSizeMode = 2;
    };
    WindowManager = {
      EnableStandardClickToShowDesktop = false;
    };
    SoftwareUpdate = {
      AutomaticallyInstallMacOSUpdates = false;
    };
    screensaver = {
      askForPassword = true;
      askForPasswordDelay = 0;
    };
    loginwindow = {
      GuestEnabled = false;
      SHOWFULLNAME = false;
    };
  };
}
