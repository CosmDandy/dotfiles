#!/usr/bin/env zsh
set -eu
root=${0:A:h:h:h}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp DOTFILES_DIR=$tmp/dot XDG_CACHE_HOME=$tmp/cache XDG_STATE_HOME=$tmp/state
source "$root/tools/zsh/conf.d/devpod.zsh"
mkdir -p "$DOTFILES_DIR/private/devpod" "$HOME/.ssh"
ln -s "$root/tools" "$DOTFILES_DIR/tools"
pin=$DOTFILES_DIR/private/devpod/gitlab_known_hosts
file=$HOME/.ssh/known_hosts
ssh-keygen -q -t ed25519 -N '' -f "$tmp/test"
key=$(cut -d' ' -f1-2 "$tmp/test.pub")
endpoint='[git.example.test]:2222'
print -r -- "$endpoint $key" > "$pin"
fixture=glpat-fixture
rbw() {
  case "$*" in
    'get gitlab-token') print -r -- "$fixture" ;;
    'get --field uris gitlab-token') print 'https://git.example.test' ;;
    *) return 1 ;;
  esac
}
_dp_ensure_running() { [[ $1 == git-lab ]]; }
_dp_log() { return 0; }
_dp_exec() {
  [[ $1 == git-lab && $2 != *$fixture* ]] || return 99
  if [[ $2 == 'sh -c '* ]]; then
    command sh -c "$2"
  else
    [[ $2 == *'auth login --hostname git.example.test'* && $(</dev/stdin) == $fixture ]] || return 99
    print ok >> "$tmp/login"
  fi
}
output=$(dp secrets git-lab gitlab 2>&1)
[[ $output != *$fixture* && $(< "$tmp/login") == ok ]]
cmp "$file" "$pin"
print -r -- "other.test $key" > "$file"
dp secrets git-lab gitlab >/dev/null
ssh-keygen -F other.test -f "$file" >/dev/null
ssh-keygen -F "$endpoint" -f "$file" >/dev/null
cp "$file" "$tmp/before"
dp secrets git-lab gitlab >/dev/null
cmp "$file" "$tmp/before"
ssh-keygen -q -t ed25519 -N '' -f "$tmp/new"
print -r -- "$endpoint $(cut -d' ' -f1-2 "$tmp/new.pub")" > "$pin"
if dp secrets git-lab gitlab >/dev/null 2>&1; then exit 1; fi
print -r -- "other.test $key" > "$pin"
if dp secrets git-lab gitlab >/dev/null 2>&1; then exit 1; fi
cmp "$file" "$tmp/before"
[[ $(wc -l < "$tmp/login") -eq 3 ]]
print 'PASS: trusted GitLab key, port, repeat delivery, unrelated hosts, mismatches refused'
