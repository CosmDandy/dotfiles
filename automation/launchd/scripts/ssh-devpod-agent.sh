#!/usr/bin/env bash
# Isolate DevPod's forwarded agent from the main agent. DevPod regenerates
# its forwarding settings, and IdentitiesOnly does not narrow the keys
# available through the forwarded agent.
#
# Keep the socket outside ~/.ssh: it is runtime state, not configuration.
# Use Apple's OpenSSH binaries for Keychain support even if Nix comes first in PATH.

set -uo pipefail

SOCK_DIR="$HOME/.local/state/ssh-agents"
SOCK="$SOCK_DIR/devpod.sock"
KEYS=(id_ed25519_kvt id_ed25519_forge id_ed25519_sign id_ed25519_personal)

mkdir -p "$SOCK_DIR"
chmod 700 "$SOCK_DIR"
# ssh-agent will not start over an existing socket file
rm -f "$SOCK"

/usr/bin/ssh-agent -D -a "$SOCK" &
agent_pid=$!

# NOTE: the socket does not appear instantly — without the wait, ssh-add runs into nothing.
for _ in $(seq 1 50); do
  [[ -S "$SOCK" ]] && break
  sleep 0.1
done
if [[ ! -S "$SOCK" ]]; then
  echo "сокет $SOCK так и не появился" >&2
  exit 1
fi

export SSH_AUTH_SOCK="$SOCK"
for k in "${KEYS[@]}"; do
  key="$HOME/.ssh/$k"
  if [[ ! -f "$key" ]]; then
    echo "нет ключа $key — пропускаю" >&2
    continue
  fi
  # The passphrase comes from the Keychain: this runs as a launchd user agent, i.e. after
  # login, when the Keychain is unlocked.
  /usr/bin/ssh-add --apple-use-keychain "$key" || echo "не добавлен: $key" >&2
done

echo "агент готов, сокет $SOCK:"
/usr/bin/ssh-add -l

# Keep the wrapper alive while the foreground agent runs so launchd can track it.
wait "$agent_pid"
