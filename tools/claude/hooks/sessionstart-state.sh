#!/usr/bin/env bash
# Show handoff state only when available.
set -uo pipefail

input="$(cat)"
sid="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)"
sid8="${sid:0:8}"
src="$(printf '%s' "$input" | jq -r '.source // empty' 2>/dev/null)"

out=""

if [[ -n "$sid8" ]]; then
  # Name the main checkout for checklist writers so Stop can find the file.
  cwd="$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null)"
  where=""
  if [[ -n "$cwd" ]]; then
    common="$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
    [[ -n "$common" ]] && where=" in $(dirname "$common")/"
  fi
  out+="Session id: ${sid8}. Per-session files go under this id${where}: running handoff notes to PROGRESS.${sid8}.md (not PROGRESS.md directly), the session's task list to TODO.${sid8}.md."$'\n'
fi

# NOTE: Resolve handoff paths from the repository root, not a launch subdirectory.
root="$(git rev-parse --show-toplevel 2>/dev/null)"
[[ -n "$root" ]] || root="."

# After compaction, return the bounded tail of this session's snapshot.
if [[ "$src" == "compact" && -n "$sid8" && -f "$root/PROGRESS.${sid8}.md" ]]; then
  frag="$(tail -n 120 "$root/PROGRESS.${sid8}.md" | tail -c 8000)"
  if [[ -n "$frag" ]]; then
    out+="Контекст только что схлопнулся. Ниже — хвост собственного фрагмента этой сессии (PROGRESS.${sid8}.md): то, что было записано ДО компакта. Читай его как продолжение работы, а не как справку."$'\n'
    out+="$frag"$'\n\n'
  fi
fi

if [[ -f "$root/PROGRESS.md" ]]; then
  next="$(awk '/^## Next/{f=1;next} /^## /{f=0} f' "$root/PROGRESS.md" | grep -v '^[[:space:]]*$' | head -8)"
  if [[ -n "$next" ]]; then
    out+="PROGRESS.md handoff — ## Next:"$'\n'
    out+="$(printf '%s\n' "$next" | sed 's/^/  /')"$'\n'
  fi
fi

frags="$(find "$root" -maxdepth 1 \( -name 'PROGRESS.*.md' -o -name 'TODO.*.md' \) \
  ! -name "PROGRESS.${sid8}.md" ! -name "TODO.${sid8}.md" 2>/dev/null | sort)"
if [[ -n "$frags" ]]; then
  out+="Other sessions' per-session files present — read them before touching the same work. A PROGRESS fragment folds into PROGRESS.md; a TODO fragment is that session's unfinished list. Delete either only once its session has clearly ended:"$'\n'
  out+="$(printf '%s\n' "$frags" | sed 's/^/  /')"$'\n'
fi

[[ -n "$out" ]] || exit 0

jq -nc --arg c "$out" \
  '{hookSpecificOutput:{hookEventName:"SessionStart",additionalContext:$c}}'
exit 0
