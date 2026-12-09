{
  description = "Cross-platform configuration with nix-darwin and NixOS";
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    # TODO: Remove this pin when Atuin's Darwin tests pass on unstable.
    nixpkgs-atuin.url = "github:NixOS/nixpkgs/682ba80136e2c8dacd6b8900f578a72329458901";
    pi-source = {
      url = "github:earendil-works/pi/stable";
      flake = false;
    };
    darwin = {
      url = "github:nix-darwin/nix-darwin";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # declarative partitioning for the NixOS stand; nixos-anywhere drives it
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };
  outputs =
    {
      nixpkgs,
      nixpkgs-atuin,
      darwin,
      home-manager,
      disko,
      pi-source,
      ...
    }:
    let
      inherit (nixpkgs) lib;
      inherit (import ./packages.nix { inherit nixpkgs pi-source; }) mkClaudeTools mkPiTools;
      # Linux user env (DevPod/devcontainers): vscode is the stock devcontainer user,
      # cosmdandy the other linux hosts, cluster the work server kvt-d-01.
      linuxSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      users = [
        "vscode"
        "cosmdandy"
        "cluster"
      ];
      profiles = [
        "core"
        "devops"
      ];
      mkHome =
        system: user: profile:
        home-manager.lib.homeManagerConfiguration {
          pkgs = import nixpkgs {
            inherit system;
            config.allowUnfree = true; # terraform (BUSL)
          };
          extraSpecialArgs = {
            inherit profile;
            claudeTools = mkClaudeTools system;
            piTools = mkPiTools system;
          };
          modules = [
            ./home
            {
              home.username = user;
              home.homeDirectory = "/home/${user}";
            }
          ];
        };
      mkDarwin =
        hostname:
        darwin.lib.darwinSystem {
          specialArgs = { inherit hostname; };
          modules = [
            ./darwin.nix
            (./hosts + "/${hostname}.nix")
            home-manager.darwinModules.home-manager
            (
              { config, pkgs, ... }:
              let
                system = pkgs.stdenv.hostPlatform.system;
                piTools = mkPiTools system;
              in
              {
                _module.args = {
                  inherit piTools;
                  claudeTools = mkClaudeTools system;
                  atuinPackage = nixpkgs-atuin.legacyPackages.${system}.atuin;
                };
                home-manager = {
                  useGlobalPkgs = true;
                  useUserPackages = true;
                  extraSpecialArgs = { inherit piTools; };
                  backupFileExtension = "hm-backup";
                  overwriteBackup = true;
                  users.${config.system.primaryUser} = {
                    imports = [
                      ./home/files.nix
                      ./home/hooks.nix
                      ./home/pi.nix
                    ];
                    home.stateVersion = "26.05";
                    manual.manpages.enable = false;
                  };
                };
              }
            )
          ];
        };
      # NixOS hosts. The user layer is the SAME ./home module set as the Linux
      # homeConfigurations and the darwin one — home-manager runs as a NixOS module
      # here, so `home-manager switch` is wrong on these hosts just as it is on macOS;
      # the entry point is `nixos-rebuild switch`.
      mkNixos =
        {
          hostname,
          user,
          profile,
          system ? "x86_64-linux",
        }:
        nixpkgs.lib.nixosSystem {
          inherit system;
          specialArgs = { inherit user hostname disko; };
          modules = [
            (./hosts + "/${hostname}")
            home-manager.nixosModules.home-manager
            {
              home-manager = {
                useGlobalPkgs = true;
                useUserPackages = true;
                # see mkDarwin: activation must not die on a pre-existing file
                backupFileExtension = "hm-backup";
                overwriteBackup = true;
                extraSpecialArgs = {
                  inherit profile;
                  claudeTools = mkClaudeTools system;
                  piTools = mkPiTools system;
                };
                users.${user}.imports = [ ./home ];
              };
            }
          ];
        };
    in
    {
      darwinConfigurations =
        lib.mapAttrs'
          (
            file: _:
            let
              hostname = lib.removeSuffix ".nix" file;
            in
            lib.nameValuePair hostname (mkDarwin hostname)
          )
          (
            lib.filterAttrs (file: type: type == "regular" && lib.hasSuffix ".nix" file) (
              builtins.readDir ./hosts
            )
          );

      # Proxmox stand (VMID 9002 on pve-local-l-02), provisioned with nixos-anywhere.
      nixosConfigurations.nixos-stand = mkNixos {
        hostname = "nixos-stand";
        user = "cosmdandy";
        profile = "devops";
      };

      # Linux user environments, attribute <user>-<profile>-<system>.
      homeConfigurations = lib.listToAttrs (
        lib.concatMap (
          system:
          lib.concatMap (
            user:
            map (profile: {
              name = "${user}-${profile}-${system}";
              value = mkHome system user profile;
            }) profiles
          ) users
        ) linuxSystems
      );

      packages = lib.genAttrs ([ "aarch64-darwin" ] ++ linuxSystems) (system: {
        claude-guard = (mkClaudeTools system).guard;
        claude-cli = (mkClaudeTools system).cli;
        pi = (mkPiTools system).agent;
        pi-statusline = (mkPiTools system).statusline;
        pi-subagents = (mkPiTools system).subagents;
      });

      # NOTE: without formatter.<system> the `nix fmt` command does not work at all.
      # nixfmt (RFC 166), not nixfmt-classic — the same one the rules and CI call.
      formatter = lib.genAttrs ([ "aarch64-darwin" ] ++ linuxSystems) (
        system: (import nixpkgs { inherit system; }).nixfmt
      );
    };
}
