# Proxmox stand disk layout for nixos-anywhere. SeaBIOS needs an EF02 BIOS boot
# partition, not an ESP. Allocate swap before root, which consumes the remaining space.
{
  disko.devices.disk.main = {
    # virtio-scsi-single, the only disk the VM has
    device = "/dev/sda";
    type = "disk";
    content = {
      type = "gpt";
      partitions = {
        boot = {
          priority = 1;
          size = "1M";
          type = "EF02";
        };
        # NOTE: swap is not optional here — a switch of the devops profile compiles
        # ~40 treesitter parsers and mason's C modules, and the same 16 GiB has to
        # hold the build while the kexec installer keeps its whole store in RAM.
        swap = {
          priority = 2;
          size = "8G";
          content.type = "swap";
        };
        root = {
          priority = 3;
          size = "100%";
          content = {
            type = "filesystem";
            format = "ext4";
            mountpoint = "/";
          };
        };
      };
    };
  };
}
