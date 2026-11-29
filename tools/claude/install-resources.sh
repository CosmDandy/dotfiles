#!/usr/bin/env bash
set -eu
src=$(cd "$(dirname "$0")" && pwd)
root=$HOME/.claude
mode=${1:-install}
case $mode in install|--verify|--check) ;; *) exit 2;; esac

for group in commands labs output-styles; do
  link=$root/$group
  if [[ -L $link && $(readlink "$link") == */tools/claude/custom/"$group" ]]; then
    case $mode in
      install) rm "$link";; --verify) exit 1;; --check) echo "Remove legacy link: $link";;
    esac
  fi
done

for group in agents rules skills; do
  dest=$root/$group
  if [[ -L $dest ]]; then
    case $(readlink "$dest") in
      */tools/claude/custom/"$group") ;;
      *) echo "Refusing unrelated link: $dest" >&2; exit 1;;
    esac
    case $mode in
      --verify) exit 1;; --check) echo "Replace legacy link: $dest";; install) rm "$dest";;
    esac
  fi
  inputs=("$src/$group"/*)
  if [[ $group == skills ]]; then inputs+=("$src"/../pi/skills/ops-*); fi
  for item in "${inputs[@]}"; do
    [[ -e $item ]] || exit 1
    while IFS= read -r file; do
      rel=${file#"$(dirname "$item")"/}
      target=$dest/$rel
      parent=${target%/*}
      dir=$parent
      while [[ $dir != "$dest" ]]; do
        [[ ! -L $dir ]] || { echo "Refusing nested link: $dir" >&2; exit 1; }
        dir=${dir%/*}
      done
      [[ ! -L $target && ! -d $target ]] || exit 1
      case $mode in
        --verify) cmp -s "$file" "$target";;
        --check) echo "Copy: $group/$rel";;
        install) mkdir -p "$parent"; cp "$file" "$target";;
      esac
    done < <(find "$item" -type f ! -name '.DS_Store')
  done
done
