# PATH

export PATH="$HOME/.nix-profile/bin:$PATH"
export PATH="$HOME/.cargo/bin:$PATH"
export PATH="$HOME/.local/bin:$PATH"

# NOTE: Keep Homebrew initialization here; installers must not append through the managed
# symlink.
[[ -x /opt/homebrew/bin/brew ]] && eval "$(/opt/homebrew/bin/brew shellenv)"

# XDG base directories

export XDG_CONFIG_HOME="$HOME/.config"
export XDG_DATA_HOME="$HOME/.local/share"
export XDG_CACHE_HOME="$HOME/.cache"
export XDG_STATE_HOME="$HOME/.local/state"
# NOTE: Preserve existing history and completion dump paths; changing them requires migration.

export VISUAL='nvim'
export EDITOR='nvim'
export COLORTERM='truecolor'

# Resource limits

# NOTE: Raise the soft fd limit for Nix/libgit2 on macOS; never lower an existing higher limit.
_nofile_soft=$(ulimit -Sn 2>/dev/null)
if [ -n "$_nofile_soft" ] && [ "$_nofile_soft" != "unlimited" ] && [ "$_nofile_soft" -lt 10240 ] 2>/dev/null; then
  ulimit -n 10240 2>/dev/null || true
fi
unset _nofile_soft
