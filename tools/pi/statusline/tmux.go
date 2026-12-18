package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func runTmuxBadges(args []string) {
	var app string
	if len(args) == 2 {
		app = paneApp(args[0], args[1])
	}
	if suffix := titleSuffix(app, attentionBadge()); suffix != "" {
		fmt.Println(suffix)
	}
}

func paneApp(cmd, tty string) string {
	switch cmd {
	case "zsh", "bash", "fish", "sh":
		return ""
	}
	if cmd == "node" || (cmd != "" && cmd[0] >= '0' && cmd[0] <= '9') {
		out, err := exec.Command("ps", "-t", tty, "-o", "args=").Output()
		if err == nil {
			return agentName(cmd, string(out))
		}
	}
	return cmd
}

func agentName(cmd, processes string) string {
	for _, line := range strings.Split(processes, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		switch filepath.Base(fields[0]) {
		case "pi":
			return "pi"
		case "claude":
			cmd = "claude"
		}
	}
	return cmd
}

func titleSuffix(app, badge string) string {
	var suffix string
	if app != "" {
		suffix = " · " + app
	}
	if badge != "" {
		suffix += " · " + badge
	}
	return suffix
}

func attentionBadge() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return windowBadge(home, time.Now())
}

func windowBadge(home string, now time.Time) string {
	dir := filepath.Join(home, ".pi", "agent", "cache", "statusline", "sessions")
	entries, _ := os.ReadDir(dir)
	oldest, newest := now.Add(-90*time.Second).UnixMilli(), now.UnixMilli()
	windows := make(map[int]struct{})
	for _, entry := range entries {
		name := entry.Name()
		pid, err := strconv.Atoi(strings.TrimSuffix(name, ".json"))
		if err != nil || pid <= 0 || name != strconv.Itoa(pid)+".json" {
			continue
		}
		var record struct {
			PID    int
			At     int64
			State  string
			Window string
		}
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || json.Unmarshal(raw, &record) != nil || record.PID != pid || record.At < oldest || record.At > newest {
			continue
		}
		if err := syscall.Kill(pid, 0); err != nil && err != syscall.EPERM {
			continue
		}
		if record.State != "idle" && record.State != "waiting" {
			continue
		}
		if window, err := strconv.Atoi(record.Window); err == nil && window >= 0 {
			windows[window] = struct{}{}
		}
	}
	if len(windows) == 0 {
		return ""
	}
	labels := make([]string, 0, len(windows))
	for _, window := range slices.Sorted(maps.Keys(windows)) {
		labels = append(labels, strconv.Itoa(window))
	}
	return "○ " + strings.Join(labels, " ")
}
