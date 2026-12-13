{ nixpkgs, pi-source }:
let
  # Expose the PreToolUse hook as `nix build .#claude-guard`.
  mkGuard =
    system:
    let
      pkgs = import nixpkgs { inherit system; };
    in
    pkgs.buildGoModule {
      pname = "claude-guard";
      version = "0.1.0";
      src = ../tools/claude/guard;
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
      src = ../tools/claude/cli;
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
  # darwin, NixOS): home/default.nix and darwin.nix put them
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
                  ../tools/pi/patches/vim-transcript.patch
                  ../tools/pi/patches/transcript-interaction.patch
                  ../tools/pi/patches/pi-runtime-policy.patch
                  ../tools/pi/patches/shell-outcome.patch
                  ../tools/pi/patches/codex-ws-only.patch
                  ../tools/pi/patches/which-key.patch
                  ../tools/pi/patches/update-notice.patch
                  ../tools/pi/knowledge/analytics.patch
                ];
              }
            );
        };
      };
      subagents = pkgs.buildNpmPackage {
        pname = "pi-subagents";
        version = "0.90.0";
        src = pkgs.lib.fileset.toSource {
          root = ../tools/pi/subagents;
          fileset = pkgs.lib.fileset.unions [
            ../tools/pi/subagents/package.json
            ../tools/pi/subagents/package-lock.json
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
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-fingerprints.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-advertisement.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-fleet-roster.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-foreman-capacity.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-foreman-progress.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-execute-concurrency.patch}
          cp ${../tools/pi/subagents/execute-capacity.mjs} execute-capacity.mjs
          cp ${../tools/pi/subagents/fleet-roster.mjs} bundle/dotfiles-fleet-roster.mjs
          cp ${../tools/pi/subagents/batch-fingerprints.mjs} batch-fingerprints.mjs
          popd
          mkdir -p "$out/lib"
          cp -r node_modules "$out/lib/"
        '';
      };
      statusline = pkgs.buildGoModule {
        pname = "pi-statusline";
        version = "0.1.0";
        src = ../tools/pi/statusline;
        vendorHash = null;
        postInstall = ''
          mv $out/bin/statusline $out/bin/pi-statusline
        '';
        meta.mainProgram = "pi-statusline";
      };
    };
in
{
  inherit mkClaudeTools mkPiTools;
}
