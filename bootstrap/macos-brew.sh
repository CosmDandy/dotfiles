#!/usr/bin/env zsh

set -e

source "${0:A:h}/common.sh"

if ! command -v brew &> /dev/null; then
  print_section "Installing Homebrew"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
else
  print_section "Homebrew already installed, skipping"
fi

print_section "Configuring Homebrew environment"
eval "$(/opt/homebrew/bin/brew shellenv)"
# The login shell already loads brew in tools/zsh/.zprofile; appending here would write into the clone.
