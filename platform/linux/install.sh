#!/usr/bin/env zsh

if [[ $# == 0 && ! -e /etc/devcontainer-prebuilt ]]; then
  exec "${0:A:h:h:h}/bootstrap/linux.sh"
fi
exec "${0:A:h:h:h}/container/install.sh" "$@"
