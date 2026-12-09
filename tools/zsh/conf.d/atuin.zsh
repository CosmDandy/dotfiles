# Prefer the managed config even when Atuin creates ~/.atuin/config.toml.
export ATUIN_CONFIG_DIR="${ATUIN_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/atuin}"

# Exclude Atuin widgets from autosuggestions: its wrapper can restore the old buffer after Atuin
# writes `LBUFFER`. Preserve the plugin's default escaped patterns; underscore widgets are
# skipped automatically.
typeset -ga ZSH_AUTOSUGGEST_IGNORE_WIDGETS
ZSH_AUTOSUGGEST_IGNORE_WIDGETS=(
  orig-\*
  beep
  run-help
  set-local-history
  which-command
  yank
  yank-pop
  zle-\*
  atuin-\*
)

# Keep stdout on the tty for inline Atuin; capture the selected command from stderr.
_atuin_inline_height() {
    (( $+functions[_atuin_search] )) || return 0
    typeset -g _ATUIN_INLINE_PATCHED=1
    _atuin_search() {
        emulate -L zsh
        zle -I
        local output ret file
        file=${TMPDIR:-/tmp}/atuin-result.$$
        ATUIN_SHELL=zsh ATUIN_QUERY=$BUFFER atuin search "$@" -i 2> "$file"
        ret=$?
        output=$(<"$file")
        command rm -f "$file"
        # NOTE: Stderr also carries diagnostics; take the final line and reject escape sequences
        # before inserting it.
        output=${output##*$'\n'}
        [[ $output == *$'\e'* ]] && output=
        # NOTE: Reset mouse/focus reporting on return, including early exits.
        printf '\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[?1004l' > /dev/tty
        zle reset-prompt
        echo -n ${zle_bracketed_paste[1]} > /dev/tty
        if (( ret != 0 )); then
            [[ -n $output ]] && print -r -- "$output" > /dev/tty
            return $ret
        fi
        [[ -n $output ]] || return 0
        # NOTE: Clear the previous suggestion; the ignored widget does not get autosuggestions
        # cleanup.
        (( $+widgets[autosuggest-clear] )) && zle autosuggest-clear
        RBUFFER=""
        LBUFFER=${output#__atuin_accept__:}
        [[ $output == __atuin_accept__:* ]] && zle accept-line
    }
}

# For shells without the explicit setup call, wait until the widget exists and patch it once.
autoload -Uz add-zsh-hook
_atuin_widget_patch() {
    (( _ATUIN_INLINE_PATCHED )) && { add-zsh-hook -d precmd _atuin_widget_patch; return 0 }
    (( $+functions[_atuin_search] )) || return 0
    _atuin_inline_height
    add-zsh-hook -d precmd _atuin_widget_patch
}
add-zsh-hook precmd _atuin_widget_patch
