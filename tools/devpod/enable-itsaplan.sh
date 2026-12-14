#!/bin/sh
set -eu
umask 077
config=$HOME/.pi/agent/mcp.json
[ -f "$config" ] && [ ! -L "$config" ] || exit 1
tmp=$(mktemp "$config.XXXXXX")
trap 'rm -f "$tmp"' EXIT
jq -e --slurpfile defaults "$HOME/dotfiles/tools/pi/mcp.json" '
  .mcpServers.itsaplan as $server
  | $defaults[0].mcpServers.itsaplan as $expected
  | if $expected.url and $expected.headers
      and $server.url == $expected.url and $server.headers == $expected.headers
      and ($server | has("command") or has("auth") or has("oauth") | not)
    then .mcpServers.itsaplan.enabled = true
    else error("itsaplan: expected the standard Pi MCP endpoint and token file") end
' "$config" > "$tmp"
token=$HOME/.config/itsaplan/token
mkdir -p "$(dirname "$token")"
pending=$(mktemp "$token.XXXXXX")
trap 'rm -f "$tmp" "$pending"' EXIT
IFS= read -r value
[ -n "$value" ] && [ ! -d "$token" ] || exit 1
printf '%s\n' "$value" > "$pending"
mv "$pending" "$token"
if ! cmp -s "$config" "$tmp"; then
  cp -p "$config" "$config.bak-$(date +%s)"
  mv "$tmp" "$config"
fi
