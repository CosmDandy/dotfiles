{ nixpkgs, pi-source }:
let
  mkPiTools =
    system:
    let
      pkgs = import nixpkgs { inherit system; };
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
                  ../tools/pi/patches/assistant-replies.patch
                  ../tools/pi/patches/shell-outcome.patch
                  ../tools/pi/patches/codex-ws-only.patch
                  ../tools/pi/patches/which-key.patch
                  ../tools/pi/patches/update-notice.patch
                  ../tools/pi/patches/jump-to-latest.patch
                  ../tools/pi/knowledge/analytics.patch
                  ../tools/pi/patches/autocomplete-freshness.patch
                  ../tools/pi/patches/editor-layout.patch
                  ../tools/pi/patches/boundary-projection.patch
                  ../tools/pi/patches/session-truncation.patch
                  ../tools/pi/patches/session-list.patch
                  ../tools/pi/patches/session-search-cache.patch
                  ../tools/pi/patches/tool-discovery.patch
                  (pkgs.replaceVars ../tools/pi/patches/tool-binaries.patch {
                    piFdBin = "${pkgs.lib.getBin pkgs.fd}/bin";
                    piRgBin = "${pkgs.lib.getBin pkgs.ripgrep}/bin";
                  })
                  ../tools/pi/patches/file-suggestions.patch
                  ../tools/pi/patches/transcript-reveal.patch
                  ../tools/pi/patches/history-delta.patch
                  ../tools/pi/patches/scrollbar-cache.patch
                  ../tools/pi/patches/bash-snapshot.patch
                  ../tools/pi/patches/tool-delta.patch
                  ../tools/pi/patches/command-view.patch
                  ../tools/pi/patches/command-reading.patch
                  ../tools/pi/patches/stream-motion.patch
                ];
                postPatch = (args.postPatch or "") + ''
                  cp ${../tools/pi/motion.ts} packages/tui/src/motion.ts
                '';
              }
            );
        };
      };
    in
    {
      inherit agent;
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
          for file in src/extension/tool-description.js bundle/chunk-4DA22WRU.js; do
            substituteInPlace "$file" \
              --replace-fail 'Details: guide workflows/recommended-orchestration-pattern' 'Guide: {action:"guide",options:{topic:"workflows/recommended-orchestration-pattern"}}' \
              --replace-fail 'failure recovery), ' 'failure recovery). Other topics: ' \
              --replace-fail 'guide workflows/scripted-workflows' 'workflows/scripted-workflows' \
              --replace-fail 'guide tool-reference/retained-children, guide tool-reference/external-cli-agent-profiles' 'tool-reference/retained-children, tool-reference/external-cli-agent-profiles'
          done
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-fingerprints.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-advertisement.patch}
          ${pkgs.esbuild}/bin/esbuild "$(node -p 'require.resolve("yaml")')" \
            --bundle --platform=node --format=cjs --outfile=src/agents/yaml.cjs
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-fleet-roster.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-execute-concurrency.patch}
          patch --fuzz=0 -p1 < ${../tools/pi/patches/subagents-notices.patch}
          cp ${../tools/pi/subagents/execute-capacity.mjs} execute-capacity.mjs
          cp ${../tools/pi/subagents/fleet-roster.mjs} bundle/dotfiles-fleet-roster.mjs
          cp ${../tools/pi/subagents/batch-fingerprints.mjs} batch-fingerprints.mjs
          node ${../tools/pi/subagents/native-peers.mjs} ${agent}/lib/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/virtual-modules-*.js
          cp ${../tools/pi/subagents/native.mjs} bundle/native.mjs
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
  inherit mkPiTools;
}
