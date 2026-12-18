#!/usr/bin/env zsh

set -e

# NOTE: Restore PATH here: nix-darwin's zsh startup can replace the activation hook's PATH
# before the CLI check.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

# Apply DevPod settings through its CLI.

# NOTE: Leave `DOTFILES_URL` unset: our image provisions on creation; other images do not
# inherit that setup.
typeset -A DEVPOD_CONTEXT=(
  # Disable DevPod's SSH signature forwarding.
  GIT_SSH_SIGNATURE_FORWARDING  false
  # NOTE: Do not auto-add keys: it changes the curated agent and can exhaust SSH authentication
  # attempts.
  SSH_ADD_PRIVATE_KEYS          false
  SSH_AGENT_FORWARDING          true
  SSH_INJECT_DOCKER_CREDENTIALS true
  # Disable Git credential injection; normal Git access uses the forwarded agent.
  SSH_INJECT_GIT_CREDENTIALS    false
)

# Use SSH editor entry rather than DevPod IDE integration.
DEVPOD_IDE=none

DEVPOD_DEFAULT_PROVIDER=local-docker

apply_devpod_config() {
  if ! command -v devpod >/dev/null 2>&1; then
    echo "⊘ devpod CLI не найден — пропускаю настройку DevPod"
    return 0
  fi

  local rc=0

  # set-options takes every option in one call and is idempotent
  local -a opts
  local key
  for key in ${(k)DEVPOD_CONTEXT}; do
    opts+=(--option "$key=${DEVPOD_CONTEXT[$key]}")
  done
  if devpod context set-options "${opts[@]}"; then
    echo "✓ context options (${#DEVPOD_CONTEXT} шт.)"
  else
    echo "✗ devpod context set-options не сработал"
    rc=1
  fi

  if devpod ide use "$DEVPOD_IDE" >/dev/null; then
    echo "✓ ide = $DEVPOD_IDE"
  else
    echo "✗ devpod ide use $DEVPOD_IDE не сработал"
    rc=1
  fi

  # NOTE: Add only missing providers; `provider add` rejects existing names.
  if devpod provider list 2>/dev/null | grep -q "$DEVPOD_DEFAULT_PROVIDER"; then
    echo "✓ provider $DEVPOD_DEFAULT_PROVIDER"
  elif devpod provider add docker --name "$DEVPOD_DEFAULT_PROVIDER" --use -o INACTIVITY_TIMEOUT=1h; then
    echo "→ provider $DEVPOD_DEFAULT_PROVIDER добавлен"
  else
    echo "✗ provider $DEVPOD_DEFAULT_PROVIDER не добавлен"
    rc=1
  fi

  # NOTE: The SSH provider is optional; missing local configuration or reachability must not
  # fail activation.
  if devpod provider list 2>/dev/null | grep -q "kvt-d-01-ssh"; then
    echo "✓ provider kvt-d-01-ssh"
  elif devpod provider add ssh --name kvt-d-01-ssh -o HOST=kvt-vm-dev; then
    echo "→ provider kvt-d-01-ssh добавлен"
  else
    echo "⊘ provider kvt-d-01-ssh пропущен (нет ~/.ssh/config или хост недоступен)"
  fi

  if devpod provider use "$DEVPOD_DEFAULT_PROVIDER" >/dev/null; then
    echo "✓ provider use $DEVPOD_DEFAULT_PROVIDER"
  else
    echo "✗ devpod provider use $DEVPOD_DEFAULT_PROVIDER не сработал"
    rc=1
  fi

  return $rc
}

apply_devpod_config
