#!/usr/bin/env bash
# Before compaction, record observed repository state without inferring conclusions. The
# dotfiles global ignore covers progress files.
set -uo pipefail

input="$(cat)"
trigger="$(printf '%s' "$input" | jq -r '.trigger // "unknown"')"
cwd="$(printf '%s' "$input" | jq -r '.cwd // empty')"
sid="$(printf '%s' "$input" | jq -r '.session_id // empty')"
transcript="$(printf '%s' "$input" | jq -r '.transcript_path // empty')"
sid8="${sid:0:8}"

# Bound transcript parsing to recent records so large sessions do not stall the hook.
seen=""
if [[ -n "$transcript" && -r "$transcript" ]]; then
  seen="$(tail -n 4000 "$transcript" 2>/dev/null | jq -r '
    select(.type == "assistant") | .message.content[]? | select(.type == "tool_use")
    | if .name == "Read" or .name == "Edit" or .name == "Write" then "  - " + .name + " " + (.input.file_path // "")
      elif .name == "Bash" and ((.input.command // "") | test("\\b(test|check|lint|pytest|ruff|eslint|behave|opening)\\b")) then "  - Bash " + ((.input.command // "") | gsub("\n"; " ") | .[0:120])
      else empty end' 2>/dev/null | awk '!seen[$0]++' | tail -n 30)"
fi

[[ -n "$cwd" ]] || exit 0
cd "$cwd" 2>/dev/null || exit 0
root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
[[ -n "$root" ]] || exit 0

# NOTE: Write to the session fragment when an ID is available; use the shared file only without
# an ID.
if [[ -n "$sid8" ]]; then
  f="$root/PROGRESS.${sid8}.md"
else
  f="$root/PROGRESS.md"
fi
branch="$(git branch --show-current 2>/dev/null)"
dirty="$(git status --porcelain 2>/dev/null | head -25)"
stamp="$(date '+%Y-%m-%d %H:%M')"

if [[ ! -f "$f" ]]; then
  printf '# PROGRESS\n\n## Done\n\n## In progress\n\n## Next\n\n## Notes\n' > "$f" || exit 0
fi

{
  printf '\n<!-- compact %s (trigger: %s) -->\n' "$stamp" "$trigger"
  if [[ -n "$dirty" ]]; then
    printf -- '- Компакт на ветке `%s`. Незакоммиченное на этот момент:\n' "${branch:-?}"
    printf '%s\n' "$dirty" | sed 's/^/  - /'
  else
    printf -- '- Компакт на ветке `%s`, рабочее дерево чистое.\n' "${branch:-?}"
  fi
  if [[ -n "$seen" ]]; then
    printf -- '- Уже просмотрено и проверено к этому моменту (не перечитывать без причины):\n'
    printf '%s\n' "$seen"
  fi
} >> "$f"

exit 0
