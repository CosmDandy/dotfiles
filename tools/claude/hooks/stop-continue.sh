#!/usr/bin/env bash
# Continue an unattended run only from its own open TODO checkboxes. Show at most five items and
# cap automatic continuations per session (default three). Do not combine with `/goal`. Re-entry
# is expected; the persisted counter bounds it. Never nudge when the last response cannot be
# assessed.
set -uo pipefail

input="$(cat)"
sid="$(jq -r '.session_id // empty' <<<"$input" 2>/dev/null)"
[[ -n "$sid" ]] || exit 0
sid8="${sid:0:8}"
cwd="$(jq -r '.cwd // empty' <<<"$input" 2>/dev/null)"
transcript="$(jq -r '.transcript_path // empty' <<<"$input" 2>/dev/null)"
have_last_msg="$(jq -r 'has("last_assistant_message")' <<<"$input" 2>/dev/null)"
last_msg="$(jq -r '.last_assistant_message // empty' <<<"$input" 2>/dev/null)"

[[ -n "$cwd" ]] || exit 0
cd "$cwd" 2>/dev/null || exit 0
root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
[[ -n "$root" ]] || exit 0

# NOTE: Resolve the checklist in the main checkout for linked worktrees.
gitdir="$(git rev-parse --path-format=absolute --git-dir 2>/dev/null)"
common="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
if [[ -n "$common" && "$gitdir" != "$common" ]]; then
  main_root="$(dirname "$common")"
  [[ -d "$main_root" ]] && root="$main_root"
fi

todo="$root/TODO.${sid8}.md"
[[ -f "$todo" ]] || exit 0

open_items="$(grep -E '^[[:space:]]*- \[ \]' "$todo" 2>/dev/null)"
[[ -n "$open_items" ]] || exit 0

# The last message is the authoritative source per the hooks reference (it may be
# missing from the transcript at Stop time even when the field is populated), so
# it is read straight from the input. The transcript is only a fallback for
# harnesses that don't send the field yet.
msg_text="$last_msg"
if [[ "$have_last_msg" != "true" ]]; then
  # No message in the input and no readable transcript: nothing to judge, so no
  # nudge — the same "never block from an uncertain read" as the jq case below.
  [[ -n "$transcript" && -f "$transcript" ]] || exit 0
  msg_text="$(tail -n 200 "$transcript" 2>/dev/null | jq -rs '
    map(select(.type == "assistant")) | last
    | if . == null then "" else ((.message.content // [])[]? | select(.type == "text") | .text) end
  ' 2>/dev/null)"
  # jq failing on unparseable JSONL means we cannot tell whether the run already
  # reported a blocker — stay silent rather than block on that guess.
  [[ $? -eq 0 ]] || exit 0
fi

# Honor explicit blocker or completion reports, including Markdown labels. Do not treat
# incidental 'blocked' prose as a report. Match Cyrillic case explicitly under the C locale.
lead='^[[:space:]]*(-|\*|>|✘|✔|!|\?|»)?[[:space:]]*(\*\*|__|`)?'
if grep -qiE "${lead}(needs input|failed|result)(\*\*|__|\`)?:" <<<"$msg_text" \
  || grep -qE '^[[:space:]]*✘[[:space:]]*failed' <<<"$msg_text" \
  || grep -qiE "${lead}blocked:|(^|[^[:alnum:]-])blocked (on|by)[[:space:]]" <<<"$msg_text" \
  || grep -qE '(^|[^[:alnum:]])([Зз]аблокирован[аоы]?|[Бб]локирует)([^[:alnum:]]|$)' <<<"$msg_text"; then
  exit 0
fi

max="${STOP_CONTINUE_MAX:-3}"

state_dir="${HOME}/.claude/.state/stop-continue"
mkdir -p "$state_dir" 2>/dev/null || exit 0
# latches are per session_id; drop stale ones so the directory does not grow forever
find "$state_dir" -type f -mtime +7 -delete 2>/dev/null || true
state="$state_dir/$sid"

count=0
prev_hash=""
prev_size=""
if [[ -f "$state" ]]; then
  count="$(jq -r '.count // 0' "$state" 2>/dev/null)"
  prev_hash="$(jq -r '.items_hash // empty' "$state" 2>/dev/null)"
  prev_size="$(jq -r '.transcript_size // empty' "$state" 2>/dev/null)"
  [[ "$count" =~ ^[0-9]+$ ]] || count=0
fi

# NOTE: Try GNU md5sum first, then BSD md5.
items_hash="$(printf '%s' "$open_items" | md5sum 2>/dev/null | awk '{print $1}')"
[[ -n "$items_hash" ]] || items_hash="$(printf '%s' "$open_items" | md5 2>/dev/null)"

cur_size=""
if [[ -n "$transcript" && -f "$transcript" ]]; then
  cur_size="$(stat -c %s "$transcript" 2>/dev/null || stat -f %z "$transcript" 2>/dev/null)"
fi

# Stop when the open-item hash and transcript size are unchanged, even below the cap.
if [[ -n "$prev_hash" && "$items_hash" == "$prev_hash" \
  && -n "$prev_size" && -n "$cur_size" && "$cur_size" == "$prev_size" ]]; then
  exit 0
fi

n_open="$(printf '%s\n' "$open_items" | grep -c .)"

if (( count >= max )); then
  note="stop-continue: stopped after ${count} continuation(s); ${n_open} item(s) still open in TODO.${sid8}.md"
  printf '%s\n' "$note" >&2
  jq -nc --arg m "$note" '{systemMessage:$m}'
  exit 0
fi

new_count=$((count + 1))
jq -nc --arg h "$items_hash" --arg s "${cur_size:-0}" --argjson c "$new_count" \
  '{count:$c, items_hash:$h, transcript_size:($s|tonumber)}' >"$state" 2>/dev/null

first5="$(printf '%s\n' "$open_items" \
  | sed -E 's/^[[:space:]]*- \[ \][[:space:]]*//' \
  | head -5 | awk 'ORS="; "' | sed -E 's/; $//')"

reason="Your task list still has open items: ${first5}. Continue with them. If one is blocked, say what is blocking it. (automatic continuation ${new_count} of ${max})"

jq -nc --arg r "$reason" '{decision:"block", reason:$r}'
exit 0
