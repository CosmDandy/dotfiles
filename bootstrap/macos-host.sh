#!/usr/bin/env zsh

if (( $# != 2 )) || [[ $1 != --host ]]; then
  print -u2 'Usage on macOS: install.sh --host NAME'
  exit 2
fi

name=$2
root=${0:A:h:h}
hostfile="nix/hosts/$name.nix"
if [[ -z $name || $name == *[^a-zA-Z0-9-]* || ! -f $root/$hostfile || -L $root/$hostfile ||
      $(git -C "$root" ls-files -- ":(literal)$hostfile") != "$hostfile" ]]; then
  print -u2 -r -- "Unknown Mac host: $name. Choose a configuration from nix/hosts/."
  exit 1
fi
print -r -- "$name"
