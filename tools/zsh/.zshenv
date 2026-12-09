# System compinit would scan fpath before .zshrc can load its own completion dump.
# nix-darwin's /etc/zshrc checks this on its first line and returns.
NOSYSZSHRC=1

# Debian and Ubuntu let us skip just the system compinit.
skip_global_compinit=1
