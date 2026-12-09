{
  config,
  pkgs,
  hostname,
  claudeTools,
  piTools,
  atuinPackage,
  ...
}:
{
  # Determinate manages the Nix daemon; set its options in nix.custom.conf below.
  nix.enable = false;

  homebrew.onActivation = {
    # autoUpdate/upgrade off: otherwise one commit gives different results on
    # different days and `--rollback` cannot roll casks back. Updates go
    # through upd. Remove undeclared casks without running their zap steps.
    autoUpdate = false;
    cleanup = "uninstall";
    upgrade = false;
    # Use the same writable trust store as the login shell.
    extraEnv.XDG_CONFIG_HOME = "${config.users.users.${config.system.primaryUser}.home}/.config";
  };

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
    # restic # automation/backup/backup.sh (disabled)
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

  system.stateVersion = 6;

  programs = {
    zsh = {
      enable = true;
      enableCompletion = true;
    };
  };

  documentation = {
    enable = false;
    doc.enable = false;
    info.enable = false;
    man.enable = true;
  };

  environment = {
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
}
