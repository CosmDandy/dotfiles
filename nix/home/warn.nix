# Shared by the common and macOS activation hooks. Record nonfatal warnings in one
# file so reportWarnings can surface skipped steps without failing an offline switch.
{ config }:
rec {
  file = "${config.home.homeDirectory}/.cache/home-manager-warnings";
  mk = msg: ''{ echo "warn: ${msg}"; echo "${msg}" >> "${file}"; }'';
}
