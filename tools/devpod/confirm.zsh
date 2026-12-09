#!/usr/bin/env zsh

# Emit fzf actions from this helper to avoid nested bind-action parsing.
# Usage: confirm.zsh arm <verb> <state> <targets> <id...>
#        confirm.zsh run <state> <targets> <selected> <base> <jobs> <signal> <runner> <flag>

emulate -L zsh

local cmd=$1; shift

case $cmd in
arm)
  local verb=$1 state=$2 targets=$3; shift 3
  local -a ids=("$@")
  ids=(${ids:#})
  (( $#ids )) || { print -rn -- ''; exit 0 }
  print -r -- "$verb" > $state
  print -rl -- $ids > $targets

  local what
  case $verb in
    recreate) what='rebuild the container from scratch — its home, and every secret in it, is replaced' ;;
    delete)   what='delete the workspace and its container for good' ;;
    *)        what="run $verb" ;;
  esac

  local names="${(j:, :)ids}"
  (( $#ids > 3 )) && names="${(j:, :)ids[1,3]} and $(( $#ids - 3 )) more"
  local R=$'\e[38;2;220;50;47m' O=$'\e[0m'

  # NOTE: Clear the workspace filter and keep one `yes` row so Enter can reach the confirmation
  # handler.
  print -rn -- "clear-query+reload(printf 'yes\\n')"
  print -rn -- "+change-prompt($verb $names — type yes> )"
  print -rn -- "+change-footer(${R}about to $what${O})"
  # The preview describes a workspace, and the rows are now yes and no — it
  # would sit there reporting "no data for yes", which reads like a fault.
  print -rn -- '+change-preview-window(hidden)'
  ;;

run)
  # Authorize only when the query is exactly `yes`; the highlighted row is not consent.
  local state=$1 targets=$2 typed=$3 base=$4 jobs=$5 signal=$6 runner=$7 flag=$8
  local verb=
  [[ -r $state ]] && verb=$(< $state)

  # Nothing armed: Enter means what it always meant.
  if [[ -z $verb ]]; then
    print -rn -- 'accept'
    exit 0
  fi

  local dot=${DOTFILES_DIR:-$HOME/.dotfiles}
  local -a restore=(
    'clear-query'
    "+reload(cat $base)"
    "+change-prompt(workspace> )"
    "+transform-footer($dot/tools/devpod/footer.zsh $flag)"
    '+change-preview-window(right,46%,border-left)'
  )

  if [[ $typed == yes ]]; then
    local -a ids=(${(f)"$(< $targets)"})
    ids=(${ids:#})
    rm -f -- $state $targets
    if (( $#ids )); then
      print -rn -- "execute-silent($runner $verb $jobs $signal ${ids})+"
    fi
    print -rn -- "${(j::)restore}"
  else
    # Anything else is a no: an empty line, a half-typed "ye", a stray Enter.
    rm -f -- $state $targets
    print -rn -- "${(j::)restore}"
  fi
  ;;
esac
