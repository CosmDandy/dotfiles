#!/usr/bin/env bash
# SessionStart: surface state that is easy to lose track of between sessions.
#
# Silent when there is nothing to report.
set -uo pipefail

input="$(cat)"
sid="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)"
sid8="${sid:0:8}"
src="$(printf '%s' "$input" | jq -r '.source // empty' 2>/dev/null)"

out=""

if [[ -n "$sid8" ]]; then
  # The Stop hook (stop-continue.sh) reads the checklist from the MAIN checkout even
  # when the session runs in a worktree, so name that directory: a bare file name
  # would be written into the worktree root and never seen.
  cwd="$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null)"
  where=""
  if [[ -n "$cwd" ]]; then
    common="$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
    [[ -n "$common" ]] && where=" in $(dirname "$common")/"
  fi
  out+="Session id: ${sid8}. Per-session files go under this id${where}: running handoff notes to PROGRESS.${sid8}.md (not PROGRESS.md directly), the session's task list to TODO.${sid8}.md."$'\n'
fi

# NOTE: searched from the repository ROOT, not from cwd — precompact-snapshot.sh and
# sessionend-fold.sh work from the root, so with claude started in a subdirectory the
# fragment would be written there while the fold looks for it in the root.
root="$(git rev-parse --show-toplevel 2>/dev/null)"
[[ -n "$root" ]] || root="."

# A compact replaces the conversation with a summary, and anything not on disk is lost.
# NOTE: precompact-snapshot.sh writes its snapshot into this session's fragment, but
# nothing read it back — SessionStart hangs on a shared matcher and did not distinguish the
# source, showing only ## Next from the common PROGRESS.md. The snapshot was written into
# the void at exactly the moment it was needed.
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
