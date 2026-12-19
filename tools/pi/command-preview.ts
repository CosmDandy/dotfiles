import { basename } from "node:path";
import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";

export type CommandPreview = { program?: string; text: string; brief: string; scope: string; priority?: string[]; change?: boolean; target?: boolean };

const programs = new Set(`
  git gh glab docker docker-compose podman nerdctl crictl ctr buildctl skopeo
  kubectl helm kustomize kubectx kubens minikube kind k3s talosctl etcdctl
  terraform tofu terragrunt ansible ansible-playbook ansible-inventory ansible-galaxy
  ansible-config ansible-doc ansible-vault ansible-lint packer vagrant
  sh bash zsh dash fish env export unset type command which whereis pwd cd test true false
  echo printf read source alias history man info help apropos whatis date cal time sleep watch timeout
  uname hostname hostnamectl uptime whoami who w id groups last lastlog loginctl timedatectl localectl
  ls tree stat file find fd locate realpath readlink dirname basename du df ncdu lsblk blkid
  mkdir mktemp touch cp mv rm rmdir ln install truncate shred dd sync rename chmod chown chgrp umask
  getfacl setfacl lsattr chattr getent useradd usermod userdel groupadd groupdel passwd su chroot
  cat tac head tail less more wc nl cut paste join sort uniq tr tee comm cmp diff patch split fold fmt
  column expand unexpand strings od hexdump xxd base64 cksum md5sum sha1sum sha256sum sha512sum
  grep egrep fgrep rg ag sed awk gawk mawk jq yq xargs parallel tar zip unzip gzip gunzip zcat
  zgrep zless bzip2 bunzip2 xz unxz zstd unzstd rsync scp sftp ssh ssh-add ssh-keygen ssh-keyscan
  ps pstree pgrep pkill kill killall top htop btop atop nice renice taskset jobs bg fg nohup disown
  lsof fuser strace ltrace perf bpftrace trace-cmd dmesg journalctl systemctl systemd-analyze systemd-cgls
  systemd-cgtop systemd-run service init reboot shutdown poweroff logger logrotate crontab at
  free vmstat iostat mpstat pidstat sar slabtop numastat nproc lscpu lsmem lsmod modinfo modprobe
  lspci lsusb dmidecode sensors sysctl ulimit prlimit lsns nsenter unshare udevadm auditctl ausearch
  findmnt mount umount mountpoint losetup swapoff swapon iotop ioping fio smartctl nvme lsscsi
  fdisk sfdisk parted partprobe mkfs fsck tune2fs resize2fs xfs_info xfs_growfs mdadm dmsetup
  pvs vgs lvs pvdisplay vgdisplay lvdisplay lvextend lvcreate zfs zpool btrfs
  ip ss netstat route arp ifconfig iw iwconfig ethtool bridge tc nmcli networkctl resolvectl
  systemd-resolve dig host nslookup drill whois ping ping6 arping tracepath traceroute mtr
  curl wget nc ncat netcat socat telnet openssl tcpdump tshark ngrep nmap iperf iperf3 iftop nload
  conntrack nft iptables ip6tables iptables-save iptables-restore firewall-cmd ufw wg wg-quick
  tailscale zerotier-cli virsh qm pct cloud-init apt apt-get apt-cache dpkg dpkg-query rpm yum dnf
  pacman apk snap flatpak make cmake ninja gcc clang python python3 perl ruby node bun deno uv
  pip pip3 ruff go cargo rustc npm npx pnpm yarn tmux screen vim nvim nano gpg sqlite3 psql
  mysql redis-cli pg_isready nginx apachectl haproxy promtool amtool logcli
`.trim().split(/\s+/));

function option(words: string[], i: number, names: string[]): [string, number] | undefined {
  const word = words[i];
  for (const name of names) {
    if (word === name && words[i + 1] && words[i + 1] !== "--") return [words[i + 1], i + 1];
    if (word.startsWith(name + "=")) return [word.slice(name.length + 1), i];
    if (name.length === 2 && word.startsWith(name) && word.length > 2) return [word.slice(2), i];
  }
}

function ssh(words: string[], prefix: string[], remote: (command: string) => CommandPreview | undefined): CommandPreview | undefined {
  let i = 0, executes = true;
  for (; i < words.length && words[i].startsWith("-"); i++) {
    const word = words[i];
    if (word === "--") { i++; break; }
    if (/^-[46AaCfGgKkMNnqsTtVvXxYy]+$/.test(word)) {
      if (/[GN]/.test(word)) executes = false;
      if (!/^-[qTtv]+$/.test(word)) prefix.push(word);
      continue;
    }
    const arg = option(words, i, ["-o", "-i", "-F", "-S", "-J", "-l", "-p", "-L", "-R", "-D", "-W", "-O"]);
    if (!arg) return;
    if (/^-[WO]/.test(word)) executes = false;
    if (!/^-[oiFS]/.test(word) || word.startsWith("-o") && /^['"]?(?:HostName|Port|User|ProxyJump|LocalForward|RemoteForward)[= ]/i.test(arg[0])) {
      prefix.push(...words.slice(i, arg[1] + 1));
    }
    i = arg[1];
  }
  if (!words[i] || /[<>]/.test(words[i])) return;
  prefix.push(words[i++]);
  const host = prefix.join(" ");
  if (host.includes("\n")) return;
  if (!executes || i === words.length) return { text: host, brief: host, scope: "" };
  const raw = words.slice(i).join(" ");
  const opaque = { text: host + " › …", brief: host + " › …", scope: "", target: true };
  if (words.slice(i).some(word => /^(?:\d*|&)[<>]/.test(word))) return opaque;
  const literal = /^'[^']*'$/.test(raw) || /^"[^"$\\\x60]*"$/.test(raw);
  if (!literal && /['"$\\]/.test(raw)) return opaque;
  const detail = remote(literal ? raw.slice(1, -1) : raw);
  if (!detail) return opaque;
  return { ...detail, text: host + " › " + detail.text, brief: host + " › " + detail.brief, target: true };
}

function fileLabel(path: string) {
  const quote = /^(['"])(.*)\1$/.exec(path);
  const value = quote?.[2] ?? path;
  const name = basename(value);
  if (!name || name === value) return path;
  const label = "…/" + name;
  return quote ? quote[1] + label + quote[1] : label;
}

function rsyncArgs(args: string[]) {
  const paths = args.findIndex(word => !word.startsWith("-"));
  if (paths < 0 || args.length - paths < 2 || !args.slice(0, paths).every(flag => /^(?:-[avnrihHz]+|--(?:ignore-existing|dry-run|delete))$/.test(flag))) return;
  const files = args.slice(paths);
  if (files.some(word => word.startsWith("-") || !/^[\w…./:@-]+$/.test(word))) return;
  const endpoint = (word: string) => {
    const colon = word.indexOf(":");
    const host = word.slice(0, colon + 1).replace(/^[\w.-]+@/, "…@");
    const path = word.slice(colon + 1);
    const suffix = path.endsWith("/") ? "/" : "";
    return host + fileLabel(suffix ? path.slice(0, -1) : path) + suffix;
  };
  const flags = args.slice(0, paths).filter(flag => flag !== "-vi" && flag !== "--ignore-existing");
  return [...flags, endpoint(files[0]), ...(files.length > 2 ? ["…"] : []), endpoint(files.at(-1)!)];
}

const filePrograms = new Set(["uv", "rsync", "ansible-playbook", "terraform", "tofu", "node", "rg", "grep"]);

function fileArgs(program: string, args: string[]): string[] | undefined {
  if (args.some(word => /^(?:\d*|&)[<>]/.test(word))) return;
  if (program === "rsync") return rsyncArgs(args);
  if (program === "uv" && args[0] === "run") {
    const options = args.slice(1);
    while (options[0] === "--offline" || options[0] === "--no-project") options.shift();
    const script = options[0] === "-m" && options[1] === "py_compile" ? 2 : 0;
    if (!/^[^-].*\.py['"]?$/.test(options[script] ?? "")) return;
    options[script] = fileLabel(options[script]);
    return ["run", ...options];
  }
  if (program === "ansible-playbook") {
    if (!args.some(arg => /\.ya?ml['"]?$/.test(arg))) return;
    return args.map(arg => !arg.startsWith("-") && /\.ya?ml['"]?$/.test(arg) ? fileLabel(arg) : arg)
      .filter((arg, i, all) => arg !== "…" || !all[i + 1]?.startsWith("…/"));
  }
  if ((program === "terraform" || program === "tofu") && args[0] === "fmt") {
    const paths = args.findIndex((arg, i) => i > 0 && !arg.startsWith("-"));
    if (paths < 0 || args.slice(paths).some(arg => arg.startsWith("-"))) return;
    return [...args.slice(0, paths), fileLabel(args[paths]), ...(paths + 1 < args.length ? ["…"] : [])];
  }
  if (program !== "node" && program !== "rg" && program !== "grep") return;
  const first = args.findIndex(word => !word.startsWith("-"));
  if (first < 0) return;
  const flags = args.slice(0, first);
  if (program === "node") {
    if (!flags.every(flag => /^(?:--check|-c|--test|--test-concurrency=\d+)$/.test(flag))) return;
    if (!/\.[cm]?[jt]s['"]?$/.test(args[first])) return;
    const rest = args.slice(first + 1);
    const tests = flags.includes("--test") && rest.length && rest.every(word => !word.startsWith("-") && /\.[cm]?[jt]s['"]?$/.test(word));
    return [...flags.filter(flag => !flag.startsWith("--test-concurrency=")), fileLabel(args[first]), ...(tests ? ["…"] : rest)];
  }
  const simple = /^-[nHiFwsSv]+$/;
  if (!flags.every(flag => simple.test(flag) || flag === "-e")) return;
  const last = args.findLastIndex(word => !word.startsWith("-"));
  if (last <= first || !/[/.]/.test(args[last])) return;
  const between: string[] = [];
  for (let i = first + 1; i < last; i++) {
    if (simple.test(args[i])) { between.push(args[i]); continue; }
    if (args[i] === "-e" && i + 1 < last) i++;
    else if (args[i].startsWith("-")) return;
    if (between.at(-1) !== "…") between.push("…");
  }
  const pattern = args[first];
  const quote = /^(['"])(.*)\1$/.exec(pattern);
  const value = quote?.[2] ?? pattern;
  const short = visibleWidth(value) > 10 ? sliceByColumn(value, 0, 9, true) + "…" : value;
  return [...flags, quote ? quote[1] + short + quote[1] : short, ...between, fileLabel(args[last]), ...args.slice(last + 1)];
}

const changes = new Set("apply create delete replace patch scale restart drain up down start stop kill rm rmi prune push run exec build pull reset rebase merge commit switch checkout restore destroy upgrade install".split(" "));
const important = /^--(?:dry-run(?:=[\w-]+)?|check|force|delete|build|destroy|auto-approve|hard|install|prune)$/;

export function commandPreview(words: string[], remote?: (command: string) => CommandPreview | undefined, raw?: string[]): CommandPreview | undefined {
  let i = 0;
  if (words[i] === "sudo") {
    i++;
    while (words[i] === "-n" || words[i] === "-E" || words[i] === "-u" && words[i + 1]) i += words[i] === "-u" ? 2 : 1;
  }
  const program = basename(words[i] ?? "");
  if (!programs.has(program)) {
    if (i !== 0 || !/^"\$[A-Za-z_]\w*"$/.test(program) || words.length !== 2 || words[1] !== "--version") return;
    const text = words.join(" ");
    return { text, brief: text, scope: "", target: true };
  }
  const prefix = [...words.slice(0, i), program];
  if (program === "ssh") {
    const opaque = prefix.join(" ") + " …";
    const preview = remote && ssh((raw ?? words).slice(i + 1), prefix, remote);
    return { ...(preview ?? { text: opaque, brief: opaque, scope: "" }), program };
  }
  const search = program === "rg" || program === "grep";
  const kube = program === "kubectl", helm = program === "helm", git = program === "git";
  const docker = program === "docker" || program === "podman";
  const terraform = program === "terraform" || program === "tofu";
  const ansible = ["ansible", "ansible-playbook", "ansible-inventory"].includes(program);
  const systemd = program === "journalctl" || program === "systemctl";
  let compose = program === "docker-compose";
  const text = [...prefix], brief = [...prefix];
  const priority: string[] = [];
  let context = "", scope = "", action = "";
  for (i++; i < words.length; i++) {
    const word = words[i];
    if (word === "--" || (docker || compose) && ["exec", "run"].includes(action) && !word.startsWith("-")) {
      text.push(...words.slice(i));
      brief.push(...words.slice(i));
      break;
    }
    if (important.test(word) || compose && action === "up" && word === "-d"
      || ansible && /^(?:-[vD]*C[vCD]*|--syntax-check|--list-hosts|--list-tasks)$/.test(word)
      || terraform && action === "fmt" && /^--?check(?:=true|=false|=0|=1)?$/.test(word)
      || program === "rsync" && /^-[avrihHz]*n[avnrihHz]*$/.test(word)) priority.push(word);
    const transport = program === "rsync" && option(words, i, ["-e", "--rsh"]);
    if (transport && /^(?:ssh|'ssh [^']+'|"ssh [^"]+")$/.test(transport[0])) { i = transport[1]; continue; }
    if ((git || search || systemd || program === "ls" || program === "ip") && word === "--color=never") continue;
    if (program === "node" && i === 1 && word === "--input-type=module" && words.at(-1) === "-") {
      text.push(word);
      continue;
    }
    if (!action && docker && !compose && word === "compose") {
      text.push(word);
      brief.push(word);
      compose = true;
      continue;
    }
    const connection = !action && docker && !compose && option(words, i, ["--host", "-H", "--config"])
      || !action && compose && option(words, i, ["--ansi", "--progress", "--parallel"]);
    if (connection) {
      if (!compose) text.push(...words.slice(i, connection[1] + 1));
      i = connection[1];
      continue;
    }
    const cluster = (kube || docker && !action && !compose) && option(words, i, ["--context"])
      || helm && option(words, i, ["--kube-context"]);
    if (cluster) { [context, i] = cluster; continue; }
    const target = (kube || helm) && option(words, i, ["--namespace", "-n"])
      || compose && !action && option(words, i, ["--project-name", "-p"])
      || ansible && option(words, i, ["--limit", "-l"])
      || terraform && !action && option(words, i, ["-chdir"])
      || git && !action && option(words, i, ["-C"]);
    if (target) {
      if (git && scope) return;
      [scope, i] = target;
      continue;
    }
    const runtime = (docker || compose) && ["run", "exec"].includes(action);
    const parameter = runtime && option(words, i, ["-p", "--publish", "-v", "--volume", "--mount", "-w", "--workdir", "-u", "--user", "--name",
      "--network", "--net", "--entrypoint", "--env-file", "-l", "--label", "-h", "--hostname", "--platform", "--restart", "--pull", "--add-host",
      "--cap-add", "--cap-drop", "--device", "--security-opt", "--cpus", "-m", "--memory", "--gpus", "--userns", "--pid", "--ulimit", "--tmpfs"]);
    if (parameter) {
      text.push(...words.slice(i, parameter[1] + 1));
      if (brief.at(-1) !== "…") brief.push("…");
      i = parameter[1];
      continue;
    }
    const secret = (docker || compose) && option(words, i, action === "login" ? ["--password", "-p"] : ["--password", "--env", "-e", "--build-arg"])
      || helm && option(words, i, ["--set", "--set-string", "--kube-token", "--password"])
      || program === "curl" && option(words, i, ["--data", "--data-raw", "--data-binary", "--json", "-d", "--cookie", "-b"]);
    if (secret) {
      const flag = word.startsWith("--") ? word.split("=")[0] : word.slice(0, 2);
      text.push(flag, "…");
      brief.push(flag, "…");
      i = secret[1];
      continue;
    }
    const format = (docker || compose) && ["ps", "inspect", "ls", "images", "stats", "info", "version", "events"].includes(action)
      && option(words, i, action === "inspect" ? ["--format", "-f"] : ["--format"]);
    if (format) { i = format[1]; continue; }
    const hidden = kube && option(words, i, ["--request-timeout", "--cache-dir", "--token", "--client-key", "--client-certificate"])
      || compose && action === "up" && option(words, i, ["--wait-timeout"])
      || git && !action && option(words, i, ["-c", "--config-env"])
      || ansible && option(words, i, ["--private-key", "--key-file", "--ssh-common-args", "--vault-password-file", "--extra-vars", "-e"])
      || terraform && option(words, i, ["-var"])
      || program === "curl" && option(words, i, ["--connect-timeout", "--max-time", "-m", "--header", "-H", "--user", "-u", "--proxy-user", "--oauth2-bearer"]);
    if (hidden) { i = hidden[1]; continue; }
    if (kube && word === "--no-headers" || compose && ["--no-ansi", "--no-color", "--quiet-pull"].includes(word)
      || (systemd || git && !action) && word === "--no-pager" || systemd && word === "--no-legend"
      || terraform && ["-no-color", "-input=false"].includes(word) || ansible && /^-v+$/.test(word)
      || program === "curl" && /^(?:-[sS]+|--silent|--show-error)$/.test(word)) continue;
    const file = compose && !action && option(words, i, ["--file", "-f"])
      || kube && option(words, i, action === "logs" ? ["--kubeconfig"] : ["--filename", "-f", "--kubeconfig"])
      || helm && option(words, i, ["--values", "-f", "--kubeconfig"])
      || ansible && option(words, i, ["--inventory", "--inventory-file", "-i"])
      || terraform && option(words, i, ["-var-file", "-out"]);
    if (file) {
      const flag = word.startsWith("--") || terraform ? word.split("=")[0] : word.slice(0, 2);
      const value = fileLabel(file[0]);
      text.push(flag + (word.includes("=") && file[1] === i ? "=" : " ") + value);
      if (brief.at(-1) !== "…") brief.push("…");
      i = file[1];
      continue;
    }
    const selector = kube && option(words, i, ["--selector", "-l"]);
    if (selector) {
      text.push("-l", selector[0]);
      brief.push("-l", selector[0]);
      i = selector[1];
      continue;
    }
    const optional = (kube || systemd) && option(words, i, ["-o", "--output"])
      || search && option(words, i, ["--glob", "--iglob", "--exclude-dir", "--exclude", "--include", ...(program === "rg" ? ["-g"] : [])])
      || ansible && option(words, i, ["--tags", "-t"]) || compose && !action && option(words, i, ["--env-file", "--project-directory", "--profile"]);
    if (optional) {
      text.push(...words.slice(i, optional[1] + 1));
      if (!kube && !systemd && brief.at(-1) !== "…") brief.push("…");
      i = optional[1];
      continue;
    }
    if (!word.startsWith("-") && (!action || kube && action === "rollout" || docker && ["container", "system", "image", "volume", "network"].includes(action))) action = word;
    text.push(word);
    brief.push(word);
  }
  const file = filePrograms.has(program) && fileArgs(program, brief.slice(prefix.length));
  return { program, text: text.join(" "), brief: (file ? [...prefix, ...file] : brief).join(" "), target: Boolean(file), scope: [context, scope].filter(Boolean).join("/"),
    priority, change: (docker || compose || git || kube || helm || terraform || systemd) && changes.has(action) };
}
