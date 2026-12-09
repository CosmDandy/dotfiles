package main

// Load ops guidance once per session and domain for commands that path-scoped rules cannot see.
// Emit context only; the guard handles permissions.

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Match at command boundaries within each physical line, never across lines.
const commandPosition = `(^|[;&|]|&&|\|\|)[[:space:]]*`

// matchesAnyLine tests each physical line independently.
func matchesAnyLine(re *regexp.Regexp, s string) bool {
	for _, line := range strings.Split(s, "\n") {
		if re.MatchString(line) {
			return true
		}
	}
	return false
}

var opsctxDomains = []struct {
	name string
	re   *regexp.Regexp
}{
	{"remote", regexp.MustCompile(commandPosition + `(ssh|scp|rsync|ansible|ansible-playbook)\b`)},
	{"net", regexp.MustCompile(commandPosition + `(ip|tcpdump|ss|nft|iptables|dig|getent|resolvectl|mtr|bridge)\b`)},
	{"metal", regexp.MustCompile(commandPosition + `(ipmitool|racadm|redfishtool)\b`)},
	{"vm", regexp.MustCompile(commandPosition + `(utmctl|limactl|virsh|virt-clone|virt-sysprep|qemu-img)\b`)},
}

var opsctxMessages = map[string]string{
	"remote": `Ops domain: REMOTE (ssh). Load the ops-remote skill now. Non-negotiable: BatchMode=yes + ConnectTimeout + -T so a prompt fails fast instead of eating the tool timeout; reuse one connection (ControlMaster/ControlPath/ControlPersist); anything over ~45s runs detached under tmux/systemd-run and is polled, never in the foreground — the 45s tool clock only backgrounds the local ssh client, the remote job stays tied to that channel and dies on SIGHUP if it drops; back up any remote file before editing it in place; no sudo (the guard denies it) — ask the user to run privileged steps.`,
	"net":    `Ops domain: NETWORK. Load the ops-net skill now. Non-negotiable: dump a baseline to a file first (ip -br a; ip r; ip n; ss -tulpn; nft list ruleset); read-only tools before any change; change ONE thing at a time and re-measure in the order link -> addr -> route -> neigh -> DNS -> firewall -> app; if the change touches the path you are connected through, arm a rollback BEFORE applying; check DNS with getent/resolvectl rather than dig alone; bound every capture (-nn, explicit BPF filter, -c N).`,
	"metal":  `Ops domain: BARE-METAL / BMC. Load the ops-metal skill now. Non-negotiable: prove a live console (sol info AND actual output) BEFORE any power, boot-order or BIOS change; power soft before reset/off; bootdev is one-shot unless options=persistent; never mc reset cold while the BMC is your only path in; never flash firmware over that only path; pass credentials via -E or -f, never -P.`,
	"vm":     `Ops domain: VM lifecycle. Load the ops-vm skill now. Non-negotiable: a clone is not usable until UUID, every MAC, /etc/machine-id, SSH host keys and the cloud-init instance-id are regenerated (virt-sysprep does all five); snapshot before risky changes; never boot a clone on the same L2 as its source before the MAC is changed.`,
}

type opsctxOutput struct {
	HookSpecificOutput struct {
		HookEventName     string `json:"hookEventName"`
		AdditionalContext string `json:"additionalContext"`
	} `json:"hookSpecificOutput"`
}

func runOpsctx(_ []string) {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		return
	}

	var in map[string]any
	if err := json.Unmarshal(raw, &in); err != nil {
		return
	}

	cmd, _ := dig(in, "tool_input", "command").(string)
	if cmd == "" {
		return
	}

	domain := ""
	for _, d := range opsctxDomains {
		if matchesAnyLine(d.re, cmd) {
			domain = d.name
		}
	}
	if domain == "" {
		return
	}

	// Touch latch state only for recognized ops commands.
	sid := "nosession"
	if v, ok := in["session_id"]; ok && v != nil {
		if s, ok := v.(string); ok {
			sid = s
		}
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	state := filepath.Join(home, ".claude", ".state", "opsctx")
	if err := os.MkdirAll(state, 0o755); err != nil {
		return
	}

	// Prune stale per-session latches.
	cleanupStaleLatches(state)

	latch := filepath.Join(state, sid+"."+domain)
	if _, err := os.Stat(latch); err == nil {
		return
	}
	f, err := os.OpenFile(latch, os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	f.Close()

	var out opsctxOutput
	out.HookSpecificOutput.HookEventName = "PreToolUse"
	out.HookSpecificOutput.AdditionalContext = opsctxMessages[domain]
	emitJSON(out)
}

func cleanupStaleLatches(dir string) {
	cutoff := time.Now().Add(-7 * 24 * time.Hour)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		if info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

// dig returns nil on any missing or wrongly typed step.
func dig(v any, keys ...string) any {
	for _, k := range keys {
		m, ok := v.(map[string]any)
		if !ok {
			return nil
		}
		v = m[k]
	}
	return v
}

// Emit one compact JSON line with the response fields in struct order.
func emitJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		fmt.Fprintln(os.Stderr, "claude-cli: encoding output:", err)
	}
}
