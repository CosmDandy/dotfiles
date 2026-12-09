#!/usr/bin/env bash
# Load the commit-signing key at login. Git's public-key signing configuration
# needs the private key in the agent selected by SSH_AUTH_SOCK. This signing-only
# key is not added by ordinary SSH connections, and the DevPod agent is separate.
#
# Use Apple's ssh-add for Keychain support even if Nix comes first in PATH.

set -uo pipefail

KEY="$HOME/.ssh/id_ed25519_sign"

# The inherited socket selects the system agent. Treat its absence as a configuration error.
if [[ -z "${SSH_AUTH_SOCK:-}" ]]; then
  echo "SSH_AUTH_SOCK не задан — системный агент недоступен" >&2
  exit 1
fi

if [[ ! -f "$KEY" ]]; then
  echo "нет ключа $KEY" >&2
  exit 1
fi

# Check the fingerprint first to avoid an unnecessary Keychain lookup on repeat runs.
fp=$(/usr/bin/ssh-keygen -lf "$KEY.pub" 2>/dev/null | awk '{print $2}')
if [[ -n "$fp" ]] && /usr/bin/ssh-add -l 2>/dev/null | grep -qF "$fp"; then
  echo "ключ подписи уже в агенте: $fp"
  exit 0
fi

# The passphrase comes from the Keychain, which is unlocked because a user agent starts
# after login.
/usr/bin/ssh-add --apple-use-keychain "$KEY"
/usr/bin/ssh-add -l
