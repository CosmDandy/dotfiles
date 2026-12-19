#!/usr/bin/env bash
set -euo pipefail

defaults=$1
settings=$2
models=${3:-}
tmp=$(mktemp "${settings}.subagents.XXXXXX")
trap 'rm -f "$tmp"' EXIT
jq -e --slurpfile defaults "$defaults" '
  if type != "object" or (.subagents != null and (.subagents | type) != "object")
  then error("Expected a Pi settings object")
  else .
  end
  | if .defaultTools == ["+codemode"] then .defaultTools = $defaults[0].defaultTools else . end
  | $defaults[0].subagents as $managed
  | ($managed * (.subagents // {})
     # Migrate only the old managed tool lists.
     | reduce ("scout", "reviewer", "oracle") as $role (.;
         if .agentOverrides[$role].tools == ["read", "grep", "find", "ls"]
            or .agentOverrides[$role].tools == ["read", "grep", "find", "ls", "bash"]
         then .agentOverrides[$role].tools = $managed.agentOverrides[$role].tools
         else .
         end)) as $subagents
  | .subagents = $subagents
  | if (.subagents.defaultModel | IN("openai-codex/sol-medium:medium", "openai-codex/gpt-6.2-sol:medium"))
    then .subagents.defaultModel = $managed.defaultModel
    elif .subagents.defaultModel == "devpod-ws/gpt-6.2-sol:medium"
    then .subagents.defaultModel = "devpod-ws/gpt-6.3-astra:medium" else . end
  | reduce ($managed.agentOverridesByProvider["devpod-ws"] | keys[]) as $role (.;
      if .subagents.agentOverridesByProvider["devpod-ws"][$role].model == "devpod-ws/gpt-6.2-astra:xhigh"
      then .subagents.agentOverridesByProvider["devpod-ws"][$role].model = $managed.agentOverridesByProvider["devpod-ws"][$role].model
      else . end)
  | if (.subagents.defaultExtensions | type) == "array"
    then .subagents.defaultExtensions -= ["~/.pi/agent/extensions/sol-medium.ts"]
    | if .subagents.defaultExtensions == [] then del(.subagents.defaultExtensions) else . end
    else . end
  | if (.subagents.modelScope.allow // [] | index("openai-codex/sol-medium")) != null
    then .subagents.modelScope.allow |= if index("openai-codex/gpt-6.2-sol") == null
      then map(if . == "openai-codex/sol-medium" then "openai-codex/gpt-6.2-sol" else . end)
      else map(select(. != "openai-codex/sol-medium")) end
    else . end
  | if .subagents.modelScope.allow == ["openai-codex/gpt-6.2-sol", "openai-codex/gpt-6.2-astra"]
    or .subagents.modelScope.allow == ["openai-codex/gpt-6.2-sol", "openai-codex/gpt-6.2-astra", "litellm/gpt-6.3-astra"]
    then .subagents.modelScope.allow = $managed.modelScope.allow
    elif .subagents.modelScope.allow == ["openai-codex/gpt-6.2-sol"] and .subagents.defaultModel == $managed.defaultModel
    then .subagents.modelScope.allow += ["openai-codex/gpt-6.3-astra"]
    elif .subagents.modelScope.allow == ["devpod-ws/gpt-6.2-sol", "devpod-ws/gpt-6.2-astra"]
    then .subagents.modelScope.allow += ["devpod-ws/gpt-6.3-astra"] else . end
  | if .enabledModels == ["openai-codex/gpt-6.2-sol:xhigh", "openai-codex/sol-medium:medium", "openai-codex/gpt-6.2-astra:xhigh"]
    then del(.enabledModels) else . end
  | if (.defaultProvider | IN("openai-codex", "litellm", "devpod-ws")) and (.defaultModel | IN("sol-medium", "gpt-6.2-sol"))
    then .defaultModel = $defaults[0].defaultModel | .defaultThinkingLevel = $defaults[0].defaultThinkingLevel else . end
  | .httpIdleTimeoutMs = $defaults[0].httpIdleTimeoutMs
  | if (.compaction.modelOverrides | type) == "object" then
      # Remove only the old managed reserves; this settings file may also be opened by stock Pi.
      .compaction.modelOverrides |= with_entries(
        (.key | sub("^openai-codex/"; "")) as $id
        | (if ($id | IN("gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-astra", "gpt-6-luna", "gpt-6-sol", "gpt-6.2-astra")) then 95200
           elif ($id | test("^gpt-6\\.1-(sol|terra)$")) then 175000
           elif $id == "gpt-6.2-sol" then 200000 else null end) as $old
        | if (.key | startswith("openai-codex/")) and $old != null and .value.reserveTokens == $old
          then .value |= del(.reserveTokens) | select(.value != {}) else . end)
      | if .compaction.modelOverrides == {} then del(.compaction.modelOverrides) else . end
    else . end
' "$settings" > "$tmp"
if ! jq -e --slurpfile updated "$tmp" '. == $updated[0]' "$settings" >/dev/null; then
  chmod 0600 "$tmp"
  mv "$tmp" "$settings"
fi

if [[ -f $models && ! -L $models ]]; then
  rm -f "$tmp"
  tmp=$(mktemp "${models}.names.XXXXXX")
  jq '
    if (.providers["openai-codex"].modelOverrides | type) == "object" then
      .providers["openai-codex"].modelOverrides |= with_entries(
        .key as $id
        | ([ $id | capture("^gpt-(?<version>[0-9]+(?:\\.[0-9]+)?)-(?<first>[a-z])(?<rest>[a-z]*)$")
              | .version + " " + (.first | ascii_upcase) + .rest ] | first) as $short
        | if $short != null and .value.name == $short then .value |= del(.name) | select(.value != {}) else . end)
      | if .providers["openai-codex"].modelOverrides == {} then del(.providers["openai-codex"].modelOverrides) else . end
      | if .providers["openai-codex"] == {} then del(.providers["openai-codex"]) else . end
    else . end
  ' "$models" > "$tmp"
  if ! jq -e --slurpfile updated "$tmp" '. == $updated[0]' "$models" >/dev/null; then
    chmod 0600 "$tmp"
    mv "$tmp" "$models"
  fi
fi
