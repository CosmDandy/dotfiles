#!/usr/bin/env bash
set -euo pipefail

# Match the key spellings printed by list-keys, including tmux's escapes.
abc=({a..z} {A..Z} - _ "\\'" '\;' "\\\\" ',' / . '\"' : '|' '<' '?' '>')
read -r -a graphite <<< 'л й м у д г п о ж з т ц с ф ш ь я ы а в щ и к ч р е Л Й М У Д Г П О Ж З Т Ц С Ф Ш Ь Я Ы А В Щ И К Ч Р Е ю Ю н х ё э ъ б Н Х Ё Э Ъ Б'

# `modifyOtherKeys` loses physical key identity. Reinject Latin equivalents with `send-keys -K`
# so tmux can resolve bindings and encode input for the app.
{
  for mod in C- M- C-M-; do
    for i in "${!abc[@]}"; do
      printf 'bind-key -T root %s%s send-keys -K %s%s\n' "$mod" "${graphite[i]}" "$mod" "${abc[i]}"
    done
  done

  # Mirror the final command tables, never plain input or prompt text.
  for table in prefix resize copy-mode-vi; do
    tmux list-keys -T "$table" | while IFS= read -r binding; do
      if [[ $binding =~ ^(bind-key[[:space:]]+(-r[[:space:]]+)?-T[[:space:]]+[^[:space:]]+[[:space:]]+)(C-|M-)?([^[:space:]]+)([[:space:]].*)$ ]]; then
        for i in "${!abc[@]}"; do
          if [[ ${BASH_REMATCH[4]} == "${abc[i]}" ]]; then
            printf '%s%s%s%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[3]}" "${graphite[i]}" "${BASH_REMATCH[5]}"
            break
          fi
        done
      fi
    done
  done
} | tmux source-file -
