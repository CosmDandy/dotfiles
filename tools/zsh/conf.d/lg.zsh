# Layer the background-matched theme over the base config; override with `LG_THEME=light|dark`.
lg() {
    local REPLY cfg="${XDG_CONFIG_HOME:-$HOME/.config}/lazygit"
    _app_theme "$LG_THEME" || return $?
    command lazygit --use-config-file="$cfg/config.yml,$cfg/theme-$REPLY.yml" "$@"
}
