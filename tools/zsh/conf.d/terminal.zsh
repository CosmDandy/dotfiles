# Disable leftover mouse and focus reporting before each prompt, never while a TUI is running.
# Disabling an already-off mode is harmless.
_term_reports_off() {
  printf '\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[?1004l'
}
autoload -Uz add-zsh-hook
add-zsh-hook precmd _term_reports_off
