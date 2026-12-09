# The Proxmox stand shares the Linux Home Manager profile and declares its system layer in NixOS.
{
  lib,
  pkgs,
  modulesPath,
  disko,
  user,
  hostname,
  ...
}:
let
  # Keep the owner's public key available for SSH access after disko replaces the cloud-init disk contents.
  ownerKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIrGaPmqicysKoalLIq7Y6gMGX3n2vImMwCzwhTO+hM2 i@cosmdandy.dev personal file 2026-08";
  homeDir = "/home/${user}";
in
{
  imports = [
    disko.nixosModules.disko
    # virtio drivers in the initrd, no fsck on the root, ttyS0 wired up
    (modulesPath + "/profiles/qemu-guest.nix")
    ./disk.nix
  ];

  # --- boot ---------------------------------------------------------------------

  boot.loader.grub = {
    enable = true;
    # NOTE: `devices` is NOT set here — disko derives it from the EF02 partition in
    # disk.nix, and setting it again fails the build with "duplicated devices in
    # mirroredBoots".
    # NOTE: the GRUB menu on the serial line, not only the kernel. Proxmox gives this
    # VM `serial0: socket` and `vga: serial0`, so `qm terminal 9002` is the ONLY way
    # in once sshd or the network is broken — and a bootloader that talks to a VGA
    # console nobody can see makes a failed generation unrollbackable.
    extraConfig = ''
      serial --unit=0 --speed=115200
      terminal_input serial
      terminal_output serial
    '';
  };
  # tty0 first, ttyS0 last: the LAST console= is the one that gets /dev/console.
  boot.kernelParams = [
    "console=tty0"
    "console=ttyS0,115200n8"
  ];

  services.qemuGuest.enable = true; # `qm guest cmd … network-get-interfaces`

  # --- system -------------------------------------------------------------------

  networking.hostName = hostname;
  networking.useDHCP = lib.mkDefault true; # 192.168.20.0/24 has a DHCP server
  # Use the MAC-based DHCP client ID so the lease survives migration from Ubuntu to NixOS.
  networking.dhcpcd.extraConfig = "clientid";

  time.timeZone = "Europe/Moscow";
  i18n.defaultLocale = "en_US.UTF-8";

  # terraform (BUSL) is in the devops profile; useGlobalPkgs means home-manager gets
  # its pkgs from here, so the flag has to be set at the system level.
  nixpkgs.config.allowUnfree = true;

  nix.settings = {
    experimental-features = [
      "nix-command"
      "flakes"
    ];
    # a switch from the user account has to be able to write to the store
    trusted-users = [
      "root"
      user
    ];
  };
  # Prune old generations so repeated devops rebuilds do not fill the 64 GiB disk.
  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = "--delete-older-than 14d";
  };

  # Mason and Claude Code ship prebuilt binaries that expect the conventional Linux ELF loader.
  programs.nix-ld = {
    enable = true;
    # Add ICU for Mason's .NET-based Marksman; list merging preserves the standard nix-ld libraries.
    libraries = [ pkgs.icu ];
  };

  # Keep the login shell in the system closure so login works without a usable home profile.
  programs.zsh.enable = true;
  users.users.${user} = {
    isNormalUser = true;
    home = homeDir;
    extraGroups = [ "wheel" ];
    shell = pkgs.zsh;
    openssh.authorizedKeys.keys = [ ownerKey ];
  };
  # Key-only ssh and no password on the account, so sudo has no password to ask for.
  security.sudo.wheelNeedsPassword = false;

  users.users.root.openssh.authorizedKeys.keys = [ ownerKey ];
  services.openssh = {
    enable = true;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "prohibit-password"; # nixos-rebuild --target-host root@…
    };
  };

  # Everything a user actually types comes from home.packages (nix/home).
  # Only what the system itself needs lives here.
  environment.systemPackages = with pkgs; [
    git # the clone unit below, and submodule updates by hand
    curl
    vim # a fallback editor for the generation where neovim did not build
  ];

  # --- the working copy ----------------------------------------------------------

  # NOTE: home/files.nix symlinks every dotfile to ~/dotfiles/…, so the clone must
  # exist BEFORE home-manager activates or the whole home is dangling symlinks and
  # the nvim/mason hooks skip themselves (they guard on ~/.config/nvim/init.lua).
  # On Ubuntu the user clones by hand and then runs install.sh; here there is no
  # install.sh, so the system does it.
  # NOTE: https, not ssh — the stand holds no key to github. The private submodule needs a forwarded agent
  # and an explicit `git submodule update --init private`.
  systemd.services.dotfiles-clone = {
    description = "Working copy of the dotfiles repo for ${user}";
    wantedBy = [ "multi-user.target" ];
    before = [ "home-manager-${user}.service" ];
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    path = [ pkgs.git ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = user;
      Group = "users";
    };
    script = ''
      test -d ${homeDir}/dotfiles/.git && exit 0
      git clone https://github.com/CosmDandy/dotfiles.git ${homeDir}/dotfiles
    '';
  };

  # NOTE: the release this host was FIRST installed with, which is the only thing the
  # option means — it freezes stateful service defaults at what they were then. Not
  # home/default.nix's `home.stateVersion`: that is home-manager's own state and
  # legitimately differs. Never bump it on an existing host.
  system.stateVersion = "26.11";
}
