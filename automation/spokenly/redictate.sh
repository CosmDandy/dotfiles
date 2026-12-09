#!/usr/bin/env bash
# Re-transcribe and paste the last Spokenly recording. Escape can cancel
# transcription after Spokenly has already saved the audio.
#
# The app rewrites its bridge script when the local port changes; do not hardcode it.
# The launcher needs Accessibility permission to paste; otherwise the text stays on the clipboard.
set -uo pipefail

SUPPORT="$HOME/Library/Application Support/Spokenly"
HIST="$SUPPORT/History"
BRIDGE="$SUPPORT/mcp-bridge.sh"

notify() {
  osascript -e "display notification \"$1\" with title \"Spokenly\"" >/dev/null 2>&1
}

die() {
  notify "$1"
  echo "$1" >&2
  exit 1
}

[[ -f "$BRIDGE" ]] || die "Не найден mcp-bridge.sh — MCP-сервер Spokenly не включён"
port="$(awk -F= '/^PORT=/{print $2; exit}' "$BRIDGE")"
[[ -n "$port" ]] || die "В mcp-bridge.sh нет строки PORT="

# Scan only the two newest date directories to bound the search while covering
# a recording from before midnight if today's directory is empty.
days=()
while IFS= read -r d; do
  days+=("$d")
done < <(find "$HIST" -maxdepth 1 -type d -name '2[0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' 2>/dev/null \
  | sort -r | head -2)
[[ ${#days[@]} -gt 0 ]] || die "В History нет ни одного дня записей"

wav="$(find "${days[@]}" -maxdepth 1 -name '*.wav' -exec stat -f '%m %N' {} + 2>/dev/null \
  | sort -rn | head -1 | cut -d' ' -f2-)"
[[ -n "$wav" ]] || die "Не нашёл ни одной записи .wav"

req="$(jq -nc --arg p "$wav" \
  '{jsonrpc:"2.0",id:1,method:"tools/call",
    params:{name:"transcribe_file",arguments:{file_path:$p,format:"text"}}}')"

resp="$(curl -s --max-time 300 -X POST "http://localhost:${port}" \
  -H 'Content-Type: application/json' -d "$req")"
[[ -n "$resp" ]] || die "MCP-сервер Spokenly не ответил на порту ${port} — приложение запущено?"

text="$(printf '%s' "$resp" | jq -r '.result.content[0].text // empty')"
if [[ -z "$text" ]]; then
  err="$(printf '%s' "$resp" | jq -r '.error.message // "пустой ответ"')"
  die "Транскрипция не удалась: ${err}"
fi

printf '%s' "$text" | pbcopy

# Let focus return from the launcher to the input field before pasting.
sleep 0.3
osascript -e 'tell application "System Events" to keystroke "v" using command down' >/dev/null 2>&1 \
  || notify "Текст в буфере, но вставить не смог — нет прав Accessibility"
