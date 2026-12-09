#!/bin/sh
# Prefer an adjacent local build, then the installed binary on PATH. Stay silent if unavailable,
# including before Nix mounts.
bin="$(dirname "$0")/claude-cli"
[ -x "$bin" ] || bin="$(command -v claude-cli 2>/dev/null)"
[ -n "$bin" ] && [ -x "$bin" ] || exit 0
exec "$bin" "$@"
