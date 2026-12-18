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
                  ../tools/pi/patches/tool-discovery.patch
                  (pkgs.replaceVars ../tools/pi/patches/tool-binaries.patch {
                    piFdBin = "${pkgs.lib.getBin pkgs.fd}/bin";
                    piRgBin = "${pkgs.lib.getBin pkgs.ripgrep}/bin";
                  })
                  ../tools/pi/patches/file-suggestions.patch
                  ../tools/pi/patches/transcript-reveal.patch
                ];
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
          cp ${../tools/pi/subagents/execute-capacity.mjs} execute-capacity.mjs
          cp ${../tools/pi/subagents/fleet-roster.mjs} bundle/dotfiles-fleet-roster.mjs
          cp ${../tools/pi/subagents/batch-fingerprints.mjs} batch-fingerprints.mjs
          node --input-type=module - ${agent}/lib/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/virtual-modules-*.js <<'JS'
          import { mkdirSync, writeFileSync } from 'node:fs';
          const [, , chunk, ...extra] = process.argv;
          if (extra.length) throw new Error('Expected one Pi virtual module chunk');
          const { VIRTUAL_MODULES } = await import(chunk);
          function peer(name, paths = ['.']) {
            const dir = 'bundle/node_modules/' + name;
            mkdirSync(dir, { recursive: true });
            const exports = {};
            for (const path of paths) {
              const id = path === '.' ? name : name + path.slice(1);
              const file = path === '.' ? './index.mjs' : path + '.mjs';
              exports[path] = file;
              const keys = Object.keys(VIRTUAL_MODULES[id]).filter(key => key !== 'default');
              writeFileSync(dir + '/' + file, `import { VIRTUAL_MODULES } from "''${chunk}";\nexport const { ''${keys.join(', ')} } = VIRTUAL_MODULES["''${id}"];\n`);
            }
            writeFileSync(dir + '/package.json', JSON.stringify({ name, exports }));
          }
          for (const pkg of ['pi-agent-core', 'pi-ai', 'pi-coding-agent', 'pi-tui']) peer('@earendil-works/' + pkg);
          peer('typebox', ['.', './compile', './value']);
          JS
          cat > bundle/native.mjs <<'JS'
          export { getAgentDir } from '@earendil-works/pi-coding-agent';
          export { setExecuteLimit, executeAgentLimits } from '../execute-capacity.mjs';
          export { registerSubagentCapabilityCeiling } from './capability-ceiling.js';
          export const load = () => import('./index.js');
          JS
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
