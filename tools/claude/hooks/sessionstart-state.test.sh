#!/usr/bin/env bash
# Requires jq; collect all failures.
set -uo pipefail

HOOK="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/sessionstart-state.sh"
[[ -x $HOOK ]] || { echo "не найден исполняемый $HOOK"; exit 2; }
command -v jq >/dev/null || { echo "нужен jq"; exit 2; }

pass=0 fail=0
ok()  { pass=$((pass + 1)); printf '  ok    %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  FAIL  %s\n' "$1"; [[ $# -gt 1 ]] && printf '        %s\n' "$2"; }

newrepo() {
  local r; r="$(mktemp -d)"
  git -C "$r" init -q
  git -C "$r" config user.email t@example.invalid
  git -C "$r" config user.name t
  printf '%s' "$r"
}

# Assert raw output and context; change process cwd because payload cwd only supplies the path
# hint.
run_hook() {
  local sid=$1 src=$2 cwd=$3
  OUT="$(jq -nc --arg s "$sid" --arg src "$src" --arg c "$cwd" \
    '{session_id:$s, source:$src, cwd:$c, hook_event_name:"SessionStart"}' | (cd "$cwd" && "$HOOK"))"
  if [[ -n $OUT ]]; then
    CTX="$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.additionalContext // ""')"
  else
    CTX=""
  fi
}

printf '\n== ничего не сообщить — хук молчит ==\n'
HOME="$(mktemp -d)"; export HOME
R="$(newrepo)"
run_hook "" "startup" "$R"
[[ -z $OUT ]] && ok "нет sid и PROGRESS.md — тишина" \
  || bad "тишина при отсутствии данных" "$OUT"
rm -rf "$R" "$HOME"

printf '\n== структура вывода: JSON с hookSpecificOutput.additionalContext ==\n'
HOME="$(mktemp -d)"; export HOME
R="$(newrepo)"
printf '# PROGRESS\n\n## Next\n- пункт\n' > "$R/PROGRESS.md"
SID=11112222-0000-0000-0000-000000000001
run_hook "$SID" "startup" "$R"
[[ -n $OUT ]] && ok "есть что сообщить — вывод не пуст" || bad "вывод не пуст"
event="$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.hookEventName // ""')"
[[ $event == SessionStart ]] && ok "hookEventName == SessionStart" \
  || bad "hookEventName == SessionStart" "получили [$event]"
[[ -n $CTX ]] && ok "additionalContext не пуст" || bad "additionalContext не пуст"
rm -rf "$R" "$HOME"

printf '\n== Session id: именует ОСНОВНОЙ checkout, даже запущенный из воркетри ==\n'
HOME="$(mktemp -d)"; export HOME
R="$(newrepo)"
# Use physical paths to match Git's resolution of macOS temp paths.
R="$(cd "$R" && pwd -P)"
SID=33334444-0000-0000-0000-000000000002
SID8=33334444
git -C "$R" worktree add -q -b wt-start "$R/.claude/worktrees/wt-start" 2>/dev/null
if [[ -d "$R/.claude/worktrees/wt-start" ]]; then
  mkdir -p "$R/.claude/worktrees/wt-start/sub"
  run_hook "$SID" "startup" "$R/.claude/worktrees/wt-start/sub"
  [[ $CTX == *"Session id: ${SID8}."* ]] && ok "строка Session id присутствует" \
    || bad "строка Session id присутствует" "$CTX"
  [[ $CTX == *" in ${R}/"* ]] && ok "названо именно основное дерево ($R), а не воркетри" \
    || bad "названо основное дерево" "$CTX"
else
  printf '  SKIP  git worktree недоступен\n'
fi
rm -rf "$R" "$HOME"

printf '\n== PROGRESS.md ## Next и чужие фрагменты попадают в вывод, свои — нет ==\n'
HOME="$(mktemp -d)"; export HOME
R="$(newrepo)"
R="$(cd "$R" && pwd -P)"  # match the physical path git rev-parse --show-toplevel returns
SID=55556666-0000-0000-0000-000000000003
SID8=55556666
printf '# PROGRESS\n\n## Next\n- перенесённая задача\n' > "$R/PROGRESS.md"
printf 'чужой фрагмент\n' > "$R/PROGRESS.ffffffff.md"
printf -- '- [ ] чужой todo\n' > "$R/TODO.ffffffff.md"
printf 'свой фрагмент\n' > "$R/PROGRESS.${SID8}.md"
run_hook "$SID" "startup" "$R"
[[ $CTX == *"перенесённая задача"* ]] && ok "## Next из PROGRESS.md отдан" \
  || bad "## Next из PROGRESS.md отдан" "$CTX"
[[ $CTX == *"PROGRESS.ffffffff.md"* ]] && ok "чужой PROGRESS-фрагмент назван" \
  || bad "чужой PROGRESS-фрагмент назван" "$CTX"
[[ $CTX == *"TODO.ffffffff.md"* ]] && ok "чужой TODO назван" || bad "чужой TODO назван" "$CTX"
# Check the absolute path in the other-session listing, not the legitimate filename in the
# session banner.
[[ $CTX != *"$R/PROGRESS.${SID8}.md"* ]] && ok "собственный фрагмент не попал в список чужих" \
  || bad "собственный фрагмент не в списке чужих" "$CTX"
rm -rf "$R" "$HOME"

printf '\n== source=compact: хвост собственного фрагмента отдаётся, source=startup — нет ==\n'
HOME="$(mktemp -d)"; export HOME
R="$(newrepo)"
SID=77778888-0000-0000-0000-000000000004
SID8=77778888
printf '# PROGRESS\n\nнаходка до компакта\n' > "$R/PROGRESS.${SID8}.md"
run_hook "$SID" "compact" "$R"
[[ $CTX == *"находка до компакта"* ]] && ok "compact: хвост фрагмента отдан" \
  || bad "compact: хвост фрагмента отдан" "$CTX"
[[ $CTX == *"схлопнулся"* ]] && ok "compact: пояснение про продолжение работы есть" \
  || bad "compact: пояснение есть" "$CTX"
run_hook "$SID" "startup" "$R"
[[ $CTX != *"находка до компакта"* ]] && ok "startup: хвоста фрагмента нет" \
  || bad "startup: хвоста быть не должно" "$CTX"
rm -rf "$R" "$HOME"

printf '\n%d ok, %d fail\n' "$pass" "$fail"
[[ $fail -eq 0 ]]
