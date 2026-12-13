typeset -g _DP_AUTO_FILE=${${(%):-%x}:A:h}/auto-secrets
typeset -ga DP_SECRETS=(
  'claude|Claude Code token|_dp_put_claude|1'
  'age|zone age key for sops|_dp_put_age|2'
  'env|work env file (jira, gitlab, nomad…)|_dp_put_workenv|3'
  'github|GitHub token for gh|_dp_put_github|4'
  'gitlab|GitLab token and host for glab|_dp_put_gitlab|5'
  'knowledge|MCP Knowledge bearer token|_dp_put_knowledge|6'
  'pi-ws|Pi relay profile and token|_dp_put_pi_ws|7'
  'itsaplan|It’s a Plan MCP token|_dp_put_itsaplan|8'
)

_dp_secret_entry() {
  emulate -L zsh
  local e
  for e in $DP_SECRETS; do
    [[ ${${(s:|:)e}[1]} == $1 ]] && { print -r -- "$e"; return 0; }
  done
  return 1
}

_dp_auto_names() {
  emulate -L zsh
  local name
  reply=()
  [[ -r $_DP_AUTO_FILE ]] || { print -u2 "dp: cannot read $_DP_AUTO_FILE"; return 1; }
  while IFS= read -r name || [[ -n $name ]]; do
    [[ -z $name || $name == '#'* ]] && continue
    _dp_secret_entry "$name" >/dev/null || { print -u2 "dp: unknown automatic module: $name"; return 1; }
    (( ${reply[(Ie)$name]} )) || reply+=("$name")
  done < "$_DP_AUTO_FILE"
  return 0
}
