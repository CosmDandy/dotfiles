{
  pkgs,
  lib,
  profile,
  # The Go hooks (tools/claude/guard, tools/claude/cli), built from this flake's
  # own packages and handed in by mkHome. tools/claude/cli/wrapper.sh finds
  # claude-cli on PATH through this; the mac gets the same pair via
  # systemPackages in darwin-configuration.nix.
  claudeTools,
  ...
}:
let
  # --- Core: editor, shell, git ---
  corePackages = with pkgs; [
    # Neovim deps
    python313
    nodejs_24
    tree-sitter
    # nvim-treesitter needs cc at runtime to compile parsers on Linux; macOS gets clang from the CLT.
    gcc
    # CLI
    eza
    fd
    jq # several hooks (guard, lint, read, session lifecycle) parse JSON with it
    ripgrep
    starship
    # NOTE: the shell itself, so every machine runs the same version instead of
    # whatever the distro shipped. It does NOT drop zsh from the apt minimum —
    # install.sh has a zsh shebang and runs long before nix exists.
    zsh
    neovim
    tmux
    atuin
    fzf # interactive pickers for kubectx/kubens
    tmuxPlugins.tmux-thumbs # prefix+f labels; the nix build needs no cargo
    btop
    lazygit
    delta # diff renderer called by lazygit
    uv
    # The pre-commit and pre-push hooks fail closed if gitleaks is missing.
    gitleaks
    # The Claude lint hook needs these on the shell PATH. On Linux, Neovim also uses
    # these copies rather than letting Mason's bin directory shadow them.
    yamllint
    shellcheck
    # Mason's luacheck wrapper can retain a Lua store path that Nix GC later removes.
    luajitPackages.luacheck
    # Avoid a cold `uvx ruff` startup on each Python write handled by the Claude lint hook.
    ruff
    claudeTools.guard
    claudeTools.cli
    gh
    glab
    # Provide dig, host and nslookup for ops-net; drill is not a drop-in replacement.
    bind.dnsutils
    # Identify downloads by content; an HTTP error page can have an archive filename.
    file
    # Use sops and direnv with the zone-specific age key from DevPod setup.
    # Keep rbw off shared container hosts so the vault master password stays local.
    direnv
    nix-direnv
    sops
    age
  ];

  # --- DevOps: core + IaC/K8s/container tools ---
  devopsPackages = with pkgs; [
    # Go also builds Mason's jsonnet-language-server. Use nixpkgs for the development
    # tools to avoid rebuilding them with Mason in each workspace.
    go
    gopls
    gotools
    gofumpt
    delve
    golangci-lint
    terraform
    ansible
    kubectl
    kubernetes-helm
    kubectx
    talosctl # local-lab runs Talos on Proxmox
    k9s
    argocd
    yq-go
    fluxcd
    # The Claude lint hook silently skips playbook linting if ansible-lint is absent from the shell PATH.
    ansible-lint
    # terraform validate does not see non-existent instance types, dead
    # variables or provider-specific errors
    tflint
    # The image has ping, ss and ip but nothing for the path or for ports.
    # NOTE: mtr needs no privileges — ping_group_range is open in the container
    # and ICMP goes over datagram sockets. It also covers traceroute: `mtr -T -P
    # 443` does TCP.
    mtr
    netcat-gnu
    # NOTE: capture needs CAP_NET_RAW, which the container HAS in its bounding
    # set but does not inherit to a uid-1000 process — so it is `sudo tcpdump`
    # only (sudo -n works there). Changing runArgs would not help: the bounding
    # set is not the problem. Only the container's own netns is visible.
    tcpdump
    # A connect scan (-sT) works without ambient privileges; SYN scan needs
    # sudo.
    nmap
    # NOTE: needed on both ends of the link to be of any use. Measuring with
    # curl over 100 KB measures TCP ramp-up, not the ceiling.
    iperf3
  ];
in
{
  imports = [
    ./files.nix # dotfiles symlinks
    ./hooks.nix # imperative installers (claude, zinit, …)
    ./pi.nix # Shared with darwin.nix; only the Pi package list is Linux-specific.
  ];

  home.packages = corePackages ++ lib.optionals (profile == "devops") devopsPackages;

  # the home-manager CLI in the profile, for repeat switches from install.sh and
  # cron
  programs.home-manager.enable = true;

  # Keep unrelated Home Manager news from burying activation warnings.
  news.display = "silent";

  # Skip the options documentation build during switches.
  manual.manpages.enable = false;

  # Disabling the Home Manager manual alone does not remove man-db from the profile.
  programs.man.enable = false;

  # Limit Home Manager's locale archive to the image locale and the C.UTF-8 fallback.
  i18n.glibcLocales = pkgs.glibcLocales.override {
    allLocales = false;
    locales = [
      "en_US.UTF-8/UTF-8"
      "C.UTF-8/UTF-8"
    ];
  };

  home.stateVersion = "26.05";
}
