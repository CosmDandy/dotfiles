---
paths:
  - "**/*.nix"
  - "**/flake.lock"
  - "**/platform/nix/**"
---

# Nix / nix-darwin / home-manager

## Mandatory Checks

- After any change: `cd platform/nix && nix flake check --no-build --all-systems
  --no-warn-dirty`. Without `--all-systems` the Linux `homeConfigurations` are silently
  skipped on macOS and only the darwin one is evaluated.
- `nix flake check` evaluates, it does not build. A package that vanished or broke in a fresh
  nixpkgs is caught only by an actual build — that is how `blueutil` got through once.
- Never run `darwin-rebuild switch` yourself. `sudo darwin-rebuild build --flake
  ".#${HOST_CONFIG}"` is the safe gate; switching is the user's call.
- `flake.lock` IS tracked — never gitignore it. It was once ignored and pinning silently did
  nothing. Bump with `nix flake update` and commit the lock in the same commit.
- nixpkgs and nix-darwin move as a pair: nix-darwin refuses a nixpkgs release branch, so both
  stay on unstable/master together.

## This Repo's Layout — get this wrong and the edit is a no-op

- macOS imports `home/darwin.nix` → `files.nix` + `hooks.nix`. `home/default.nix`, and
  therefore `home.packages`, is Linux/DevPod only (`core` / `devops` profiles).
- A package for macOS goes into `environment.systemPackages` in `darwin-configuration.nix`.
  A tool needed on both goes in both places.
- The update entry point is `tools/update/upd` on macOS, NixOS, and Linux: `upd` performs
  the full update; `upd install` applies local configuration without updating the lock or
  existing tools. `upd --help` describes these two modes.
- `nix.enable = false` — the daemon belongs to Determinate. `nix.gc`, `nix.settings`,
  `nix.linux-builder` and the rest of `nix.*` DO NOT EXIST here. Nix settings live in
  `/etc/nix/nix.custom.conf`. upd does not prune generations or run garbage collection.
- On macOS home-manager is a nix-darwin module, so `home-manager switch` is wrong —
  `darwin-rebuild switch` is the only entry point.

## Activation Hooks (`home/hooks.nix`)

- PATH inside `home.activation` is minimal. Every external binary needs
  `lib.makeBinPath [ pkgs.foo ]` or a store path. A missing tool is a SILENTLY SKIPPED step,
  not an error — this has bitten twice already.
- Append `:/usr/bin:/bin` when a step shells out to system tools (`shasum`, `cc`, system
  `ssh` for GSSAPI); prepend `/opt/homebrew/bin` for brew binaries.
- Activation runs under `set -eu -o pipefail`: a `grep` with no match returns 1 and aborts
  every later hook. Terminate such commands with `|| true`.
- A failing step must not break activation (image builds run offline): report through the
  `warn` helper, never a bare `echo` — a bare echo never reaches the warning summary.
- Order with `lib.hm.dag.entryAfter`; anything needing profile packages goes after
  `installPackages`.
- Every hook must be idempotent and offline-tolerant — it runs on every switch, not once.

## Files

- Dotfiles are live symlinks through `config.lib.file.mkOutOfStoreSymlink`, so a repo edit
  takes effect without a switch. Keep it that way; do not convert a config to a store copy.
- `mkOutOfStoreSymlink` does not check that the target exists — submodule paths legitimately
  dangle until `git submodule update --init`.
- Copy instead of symlink when the app rewrites the file or rejects a store-owned target
  (`known_hosts`, keyboard bundles, homebrew `trust.json`). Those belong in an activation
  hook, not `home.file`.
- `home.file` for `$HOME` and `~/Library/...`; `xdg.configFile` for `~/.config`.

## Homebrew Module

- `onActivation.cleanup = "none"`: dropping a declaration does not uninstall the app or
  its data. Uninstallation is a separate explicit operation, not part of upd.
- `brew bundle` runs inside activation, so any brew failure (missing Rosetta for an Intel
  cask, untrusted tap without `trust.json`) fails the whole `darwin-rebuild switch`.

## Common Mistakes

- Suggesting `nix.gc` / `nix.settings` / a Linux builder — none exist with `nix.enable = false`.
- Putting a macOS package in `home/default.nix`, which is Linux-only.
- Bumping one input, or leaving `flake.lock` uncommitted after an update.
- Editing the store target of a symlink instead of the file in the repo.
- Assuming `nix flake check` builds anything.

## Validation Commands

```bash
cd platform/nix
nix flake check --no-build --all-systems --no-warn-dirty   # evaluate every configuration
nix-instantiate --parse home/hooks.nix >/dev/null          # syntax only, instant
nix run nixpkgs#statix -- check -o errfmt .                # anti-patterns
nix run nixpkgs#deadnix -- .                               # unused args and let-bindings
nix run nixpkgs#nixfmt -- --check *.nix home/*.nix         # official formatter (RFC 166)
sudo darwin-rebuild build --flake ".#${HOST_CONFIG}"      # build, do not activate
sudo darwin-rebuild --list-generations                     # rollback: --rollback
nix store diff-closures /nix/var/nix/profiles/system-{N,M}-link
```
