#!/usr/bin/env zsh
set -e
root=${0:A:h}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export XDG_CONFIG_HOME=$tmp
mkdir -p "$tmp/k9s/skins" "$tmp/bin"
ln -s "$commands[echo]" "$tmp/bin/lazygit"
ln -s "$commands[true]" "$tmp/bin/k9s"
export PATH="$tmp/bin:$PATH"
source "$root/conf.d/theme-detect.zsh"
source "$root/conf.d/lg.zsh"
source "$root/conf.d/k9s.zsh"
zmodload -F zsh/stat b:zstat
link=$tmp/k9s/skins/solarized.yaml
typeset -A before after
unset LG_THEME K9S_THEME
export DP_TERM_BG=light
[[ $(lg status) == "--use-config-file=$tmp/lazygit/config.yml,$tmp/lazygit/theme-light.yml status" ]]
LG_THEME=dark
[[ $(lg) == *theme-dark.yml ]]
K9S_THEME=dark
k9s
zstat -L -H before -- "$link"
[[ $before[link] == solarized-dark.yaml ]]
writes=0
ln() { (( ++writes )); command ln "$@"; }
k9s
[[ $writes == 0 ]]
unfunction ln
zstat -L -H after -- "$link"
[[ $before[inode] == $after[inode] ]]
unset K9S_THEME
k9s
[[ $(readlink "$link") == solarized-light.yaml ]]
export DP_TERM_BG=dark
k9s || exit 1
[[ $(readlink "$link") == solarized-dark.yaml ]]
unset DP_TERM_BG
_term_is_light >/dev/null && exit 1 || [[ $? == 2 ]]
print 'PASS: terminal overrides, app precedence, config layering, skin reuse and fallback'
