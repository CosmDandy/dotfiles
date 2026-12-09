# Both settings must reach Claude at launch, not just its child processes.
export CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=45
# Without the override, Claude reduces its palette to 256 colors inside tmux.
export CLAUDE_CODE_TMUX_TRUECOLOR=1

# Set the everyday mode explicitly rather than relying on client defaults.
alias cl='claude --permission-mode bypassPermissions'
# Back to semantic checks when needed for one run: swapped remotes or endpoints, deleting
# somebody's stateful resources, pushing secrets, boundaries stated in words.
alias cla='claude --permission-mode auto'
# Sandboxed research: writes only into the working directory, network by allowlist, ~/.ssh
# and tokens closed. Strict — there is no fallback outward.
alias cls='claude --settings ~/.dotfiles/tools/claude/settings.sandbox.json --permission-mode auto'

# Keep `custom:solarized` stable; the launcher, `term-theme`, and tmux hooks share
# `tools/claude/themes/apply.sh`.
_claude_theme_apply() {
    emulate -L zsh
    local theme="$1"
    if [[ -z "$theme" ]]; then
        _term_is_light
        case $? in
            0) theme=light ;;
            1) theme=dark ;;
            *)
                if [[ "$OSTYPE" == darwin* ]] && ! defaults read -g AppleInterfaceStyle &>/dev/null; then
                    theme=light
                else
                    theme=dark
                fi ;;
        esac
    fi
    "${DOTFILES_DIR:-$HOME/.dotfiles}/tools/claude/themes/apply.sh" "$theme"
}

# Probe at launch unless `CLAUDE_THEME=light|dark` is set.
claude() {
    _claude_theme_apply "$CLAUDE_THEME"
    command claude "$@"
}
