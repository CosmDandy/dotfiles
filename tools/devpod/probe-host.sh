#!/bin/sh
# Provider-side POSIX sh probe. Keep the tests in a file to avoid quoting them through multiple
# shells. Emits UID, state, image, and presence flags in registry order; dashes mean not
# checked, question marks mean the check returned no result.

TAB=$(printf '\t')

docker ps -a --filter label=dev.containers.id \
  --format "{{.ID}}${TAB}{{.Label \"dev.containers.id\"}}${TAB}{{.State}}${TAB}{{.Image}}" \
  2>/dev/null | while IFS="$TAB" read -r cid uid state image; do
    [ -n "$uid" ] || continue
    sec='--------'
    if [ "$state" = running ]; then
      # Use one exec per running container. Check root and user homes because the exec user can
      # differ from the login user. Forge config files may exist without credentials; test for a
      # nonempty entry without printing it.
      sec=$(docker exec "$cid" sh -c 'c=0; a=0; e=0; g=0; l=0; k=0; p=0; t=0
for h in /root /home/*; do
  [ -f "$h/.config/claude/token" ] && c=1
  [ -s "$h/.config/knowledge-platform/token" ] && k=1
  [ -s "$h/.config/pi-devpod/token" ] && [ -s "$h/.pi/agent/models.json" ] && p=1
  [ -s "$h/.config/itsaplan/token" ] && t=1
  [ -f "$h/.config/dp/work.env" ] && e=1
  [ -f "$h/.config/sops/age/keys.txt" ] && a=1
  grep -qE "^[[:space:]]*oauth_token:[[:space:]]*[^[:space:]#]" "$h/.config/gh/hosts.yml" 2>/dev/null && g=1
  grep -qE "^[[:space:]]*token:[[:space:]]*[^[:space:]#]" "$h/.config/glab-cli/config.yml" 2>/dev/null && l=1
done
printf "%s%s%s%s%s%s%s%s" "$c" "$a" "$e" "$g" "$l" "$k" "$p" "$t"' 2>/dev/null)
      [ -n "$sec" ] || sec='????????'
    fi
    printf '%s%s%s%s%s%s%s\n' "$uid" "$TAB" "$state" "$TAB" "$image" "$TAB" "$sec"
  done

# The completion marker distinguishes an empty response from an unanswered probe; it does not
# certify Docker succeeded.
echo '#ok'
