#!/bin/sh
# Claude Code settings call this instead of the binary directly. On macOS
# /nix mounts after login; a missing binary means silence and exit 0, not
# a visible failure in the early statusline.
#
# Lookup order: a binary next to this script (a local `go build`), then the
# profile (home.packages on Linux, systemPackages on the mac — both from
# packages.<system>.claude-cli in platform/nix/flake.nix). Nothing else
# puts one here, so without the profile there is no statusline: check with
# `command -v claude-cli`.
bin="$(dirname "$0")/claude-cli"
[ -x "$bin" ] || bin="$(command -v claude-cli 2>/dev/null)"
[ -n "$bin" ] && [ -x "$bin" ] || exit 0
exec "$bin" "$@"
