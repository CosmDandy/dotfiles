#!/usr/bin/env bash
# Stub the audio player. Skip only the playback assertion when the macOS sound file is
# unavailable; still verify silent success and collect all failures.
set -uo pipefail

HOOK="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/turn-failed-sound.sh"
[[ -x $HOOK ]] || { echo "не найден исполняемый $HOOK"; exit 2; }
command -v jq >/dev/null || { echo "нужен jq"; exit 2; }

pass=0 fail=0
ok()  { pass=$((pass + 1)); printf '  ok    %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  FAIL  %s\n' "$1"; [[ $# -gt 1 ]] && printf '        %s\n' "$2"; }

SOUND=/System/Library/Sounds/Basso.aiff
WORK="$(mktemp -d)"

INPUT="$(jq -nc \
  '{session_id:"eeee0000-0000-0000-0000-000000000001",
    cwd:"/tmp", transcript_path:"/tmp/transcript.jsonl", hook_event_name:"StopFailure"}')"

# Isolate PATH to test a genuinely missing player.
CLEAN_BIN="$WORK/clean-bin"; mkdir -p "$CLEAN_BIN"
for b in bash sh cat; do
  p="$(command -v "$b" 2>/dev/null)" && ln -s "$p" "$CLEAN_BIN/$b"
done

printf '\n== плеер недоступен на PATH — тишина, exit 0 ==\n'
OUT="$(printf '%s' "$INPUT" | PATH="$CLEAN_BIN" "$HOOK")"
RC=$?
[[ $RC -eq 0 ]] && ok "afplay недоступен — exit 0" || bad "afplay недоступен — exit 0" "RC=$RC"
[[ -z $OUT ]] && ok "afplay недоступен — нет stdout" || bad "afplay недоступен — нет stdout" "$OUT"

printf '\n== звуковой файл присутствует — плеер вызывается с ожидаемым путём ==\n'
if [[ -f $SOUND ]]; then
  STUB_BIN="$WORK/stub-bin"; mkdir -p "$STUB_BIN"
  CALL_LOG="$WORK/calls.log"; : > "$CALL_LOG"
  cat > "$STUB_BIN/afplay" <<EOF
#!/bin/sh
echo "\$*" >> "$CALL_LOG"
EOF
  chmod +x "$STUB_BIN/afplay"
  export CALL_LOG

  OUT="$(printf '%s' "$INPUT" | PATH="$STUB_BIN:$CLEAN_BIN" "$HOOK")"
  RC=$?
  [[ $RC -eq 0 ]] && ok "плеер есть — exit 0" || bad "плеер есть — exit 0" "RC=$RC"
  [[ -z $OUT ]] && ok "плеер есть — нет stdout" || bad "плеер есть — нет stdout" "$OUT"

  # Poll for the background player's stub output rather than sleeping a fixed time.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [[ -s $CALL_LOG ]] && break
    sleep 0.1
  done
  [[ -s $CALL_LOG ]] && ok "стаб afplay был вызван" || bad "стаб afplay был вызван" "лог пуст"
  grep -qF "$SOUND" "$CALL_LOG" 2>/dev/null && ok "вызван с ожидаемым путём к звуку ($SOUND)" \
    || bad "вызван с ожидаемым путём" "лог: $(cat "$CALL_LOG" 2>/dev/null)"
else
  printf '  SKIP  %s отсутствует на этой платформе — случай "плеер вызван" непроверяем\n' "$SOUND"
fi

rm -rf "$WORK"
printf '\n%d ok, %d fail\n' "$pass" "$fail"
[[ $fail -eq 0 ]]
