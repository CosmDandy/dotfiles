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
      # NOTE: the configuration is a function of (hostname, user), not a constant —
      # primaryUser used to be a hardcoded string that install-nix.sh rewrote in place with
      # sed, leaving the working tree permanently dirty. hostname is its own parameter
      # rather than derived from user, because the attribute name (macbook-cosmdandy, used
      # by install-nix.sh and upd) and networking.hostName were linked only through
      # primaryUser and would drift on another user.
      # The PreToolUse guard hook (tools/claude/guard), a Go port of the bash version,
      # exposed as a package so `nix build .#claude-guard` builds it without anyone
      # having to run `go build` by hand.
      mkGuard =
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        pkgs.buildGoModule {
          pname = "claude-guard";
          version = "0.1.0";
          src = ../../tools/claude/guard;
          vendorHash = "sha256-sULOJKCnZ9nS/EVH8Q4MhH7U9zdrcruxCKI6HqP/1a4=";
          # go test's checkPhase runs the package's own tests, and a few of them
          # exercise pushNeedsConfirm's branch resolution against a real temp git
          # repo (currentBranch shells out to `git symbolic-ref`) — not available
          # in the build sandbox by default.
          nativeCheckInputs = [ pkgs.git ];
          # buildGoModule names the binary after the package directory ("guard");
          # settings.json, the READMEs and wrapper-style lookups expect claude-guard.
          postInstall = ''
            mv $out/bin/guard $out/bin/claude-guard
          '';
          meta.mainProgram = "claude-guard";
        };
      # The hot-path CLI (tools/claude/cli), a Go port of statusline.sh,
      # claude-sessions.py, pane-title.sh and the opsctx/bashhint hooks —
      # same idea as mkGuard: one binary instead of five forking scripts.
      # Stdlib only, so there is no vendor directory at all — nixpkgs wants
      # vendorHash = null for that case rather than a hash.
      mkCli =
        system:
        (import nixpkgs { inherit system; }).buildGoModule {
          pname = "claude-cli";
          version = "0.1.0";
          src = ../../tools/claude/cli;
          vendorHash = null;
          # buildGoModule names the output after the package directory
          # ("cli") since main.go sits at the module root; rename to match
          # the binary's actual invocation name everywhere else.
          postInstall = ''
            mv $out/bin/cli $out/bin/claude-cli
          '';
          meta.mainProgram = "claude-cli";
        };
      # Both Go hooks as one special arg for every user layer (Linux home,
      # darwin, NixOS): home/default.nix and darwin-configuration.nix put them
      # on PATH, which is where tools/claude/cli/wrapper.sh looks.
      mkClaudeTools = system: {
        guard = mkGuard system;
        cli = mkCli system;
      };
      mkPiTools =
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          agent = pkgs.callPackage "${pi-source}/nix/package.nix" {
            source = pi-source;
            stdenv = pkgs.stdenv // {
              # Patch the workspace before it builds both the JS modules and the bundled CLI.
              mkDerivation =
                args:
                pkgs.stdenv.mkDerivation (
                  args
                  // pkgs.lib.optionalAttrs (args.pname == "pi-workspace-packages") {
                    patches = (args.patches or [ ]) ++ [
                      ../../tools/pi/patches/vim-transcript.patch
                      ../../tools/pi/patches/transcript-interaction.patch
                      ../../tools/pi/patches/pi-runtime-policy.patch
                      ../../tools/pi/patches/shell-outcome.patch
                      ../../tools/pi/patches/codex-ws-only.patch
                      ../../tools/pi/patches/which-key.patch
                    ];
                  }
                );
            };
          };
          subagents = pkgs.buildNpmPackage {
            pname = "pi-subagents";
            version = "0.90.0";
            src = pkgs.lib.fileset.toSource {
              root = ../../tools/pi/subagents;
              fileset = pkgs.lib.fileset.unions [
                ../../tools/pi/subagents/package.json
                ../../tools/pi/subagents/package-lock.json
              ];
            };
            npmDepsHash = "sha256-hT9cPlzhUsZSaNxJuruKkYufsWkWGJtH9tHUv/jdxSk=";
            npmFlags = [
              "--legacy-peer-deps"
              "--ignore-scripts"
            ];
            dontNpmBuild = true;
            installPhase = ''
              pushd node_modules/pi-subagents
              patch --fuzz=0 -p1 < ${../../tools/pi/patches/subagents-fingerprints.patch}
              patch --fuzz=0 -p1 < ${../../tools/pi/patches/subagents-advertisement.patch}
              patch --fuzz=0 -p1 < ${../../tools/pi/patches/subagents-fleet-roster.patch}
              patch --fuzz=0 -p1 < ${../../tools/pi/patches/subagents-foreman-capacity.patch}
              patch --fuzz=0 -p1 < ${../../tools/pi/patches/subagents-foreman-progress.patch}
              cp ${../../tools/pi/subagents/fleet-roster.mjs} bundle/dotfiles-fleet-roster.mjs
              cp ${../../tools/pi/subagents/batch-fingerprints.mjs} batch-fingerprints.mjs
              popd
              mkdir -p "$out/lib"
              cp -r node_modules "$out/lib/"
            '';
          };
          statusline = pkgs.buildGoModule {
            pname = "pi-statusline";
            version = "0.1.0";
            src = ../../tools/pi/statusline;
            vendorHash = null;
            postInstall = ''
              mv $out/bin/statusline $out/bin/pi-statusline
            '';
            meta.mainProgram = "pi-statusline";
          };
        };
      # NOTE: cpuCores/memoryGiB are DECLARED, not detected — eval must be reproducible
      # and compute the same on any machine, so the current host's specs are invisible to
      # it (getEnv needs --impure). The daemon's max-jobs/cores are derived from them.
      mkDarwin =
        {
          hostname,
          user,
          cpuCores,
          memoryGiB,
          system ? "aarch64-darwin",
        }:
        darwin.lib.darwinSystem {
          inherit system;
          specialArgs = {
            inherit
              user
              hostname
              cpuCores
              memoryGiB
              ;
            claudeTools = mkClaudeTools system;
            piTools = mkPiTools system;
            atuinPackage = nixpkgs-atuin.legacyPackages.${system}.atuin;
          };
          modules = [
            ./darwin-configuration.nix
            home-manager.darwinModules.home-manager
            ({ config, ... }: {
              # The user layer uses the same modules as the Linux homeConfigurations;
              # packages stay in systemPackages.
              home-manager = {
                useGlobalPkgs = true;
                useUserPackages = true;
                extraSpecialArgs.piTools = mkPiTools system;
                # NOTE: existing files and foreign symlinks are moved to *.hm-backup
                # instead of failing the activation, and overwriteBackup covers a file
                # reappearing (ssh recreating one) onto an occupied *.hm-backup.
                backupFileExtension = "hm-backup";
                overwriteBackup = true;
                users.${config.system.primaryUser}.imports = [ ./home/darwin.nix ];
              };
            })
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
          specialArgs = { inherit user hostname; };
          modules = [
            disko.nixosModules.disko
            ./nixos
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
      # macOS (M1). The attribute name is referenced by upd, install-nix.sh and the docs.
      darwinConfigurations.macbook-cosmdandy = mkDarwin {
        hostname = "macbook-cosmdandy";
        user = "cosmdandy";
        # MacBook Air M1: `sysctl -n hw.ncpu hw.memsize`
        cpuCores = 8;
        memoryGiB = 8;
      };

      # Proxmox stand (VMID 9002 on pve-local-l-02). Raised with nixos-anywhere, see
      # the README section "NixOS-стенд".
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
        claude-guard = mkGuard system;
        claude-cli = mkCli system;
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
