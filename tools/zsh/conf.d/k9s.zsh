# Keep `skin: solarized`; repoint the skin symlink for the detected background or
# `K9S_THEME=light|dark`.
k9s() {
    local REPLY skindir="${XDG_CONFIG_HOME:-$HOME/.config}/k9s/skins"
    _app_theme "$K9S_THEME" || return $?
    local -A skin
    if ! zmodload -F zsh/stat b:zstat || ! zstat -L -H skin +link "$skindir/solarized.yaml" 2>/dev/null ||
       [[ $skin[link] != "solarized-${REPLY}.yaml" ]]; then
        ln -sf "solarized-${REPLY}.yaml" "$skindir/solarized.yaml" 2>/dev/null
    fi
    command k9s "$@"
}
