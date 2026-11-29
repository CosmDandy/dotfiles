---
paths:
  - "**/inventory*"
  - "**/inventories/**"
  - "**/hosts.ini"
  - "**/ssh_config*"
  - "**/netplan/*.yaml"
  - "**/netplan/*.yml"
  - "**/systemd/network/*"
  - "**/dnsmasq*.conf"
  - "**/dhcpd*.conf"
  - "**/named*.conf"
  - "**/pxelinux.cfg/**"
  - "**/tftpboot/**"
  - "**/*.ipxe"
  - "**/nftables.conf"
  - "**/*.nft"
  - "**/iptables*.rules"
  - "**/talconfig.yaml"
  - "**/*machineconfig*.yaml"
  - "**/user-data"
  - "**/meta-data"
  - "**/network-config"
  - "**/*.ign"
  - "**/*.utm/**"
---

# Infrastructure Config Files

Editing one of these changes how live infrastructure behaves — the file is the control
surface, not a description of it.

- Load the matching ops skill before the edit: `ops-net` (network, PXE, DHCP, firewall),
  `ops-remote` (inventory, ssh), `ops-vm` (cloud-init, UTM), `ops-metal` (BMC).
- Back up the original before editing in place: `cp -a f f.bak-$(date +%s)`.
- Validate before applying, and prefer the tool's own checker over reasoning:
  `nft -c -f`, `sshd -t`, `netplan try`, `talosctl validate`,
  `cloud-init schema --config-file`, `ansible-inventory --graph`.
- If the change affects the path you are connected through, arm a rollback BEFORE applying
  and state it explicitly.
- Say what the rollback is. "Revert the file" is not a rollback if the service must also be
  reloaded to pick it up.
