package main

// Build the tmux window title from pane PID, foreground command, and session name. Keep the
// status-tick path cheap.

import (
	"fmt"
	"maps"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

// The system font draws this title; use a container glyph that remains visible there.
const containerGlyph = "\U000F01A7"

// Container markers are Linux-only; CLAUDE_CLI_IN_CONTAINER overrides detection in tests.
func inContainer() bool {
	if v, ok := os.LookupEnv("CLAUDE_CLI_IN_CONTAINER"); ok {
		return v == "1"
	}
	if runtime.GOOS != "linux" {
		return false
	}
	// Follow symlinks so a dangling marker does not count.
	exists := func(path string) bool {
		_, err := os.Stat(path)
		return err == nil
	}
	if exists("/proc/vz") && !exists("/proc/bc") {
		return true
	}
	if exists("/run/host/container-manager") {
		return true
	}
	if exists("/dev/incus/sock") {
		return true
	}
	if exists("/run/.containerenv") {
		return true
	}
	if exists("/.dockerenv") {
		return true
	}
	if raw, err := os.ReadFile("/run/systemd/container"); err == nil {
		line := strings.SplitN(string(raw), "\n", 2)[0]
		if line != "wsl" {
			return true
		}
	}
	return false
}

// paneTTY is `ps -o tty= -p pid`, trimmed. CLAUDE_CLI_PANE_TITLE_TTY
// overrides it for tests.
func paneTTY(pid string) string {
	if v, ok := os.LookupEnv("CLAUDE_CLI_PANE_TITLE_TTY"); ok {
		return v
	}
	out, err := exec.Command("ps", "-o", "tty=", "-p", pid).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// Identify the agent behind a node or version-number process name.
// CLAUDE_CLI_PANE_TITLE_ARGS overrides the ps output for tests.
func ttyAgent(tty string) string {
	var out string
	if v, ok := os.LookupEnv("CLAUDE_CLI_PANE_TITLE_ARGS"); ok {
		out = v
	} else {
		raw, err := exec.Command("ps", "-t", tty, "-o", "args=").Output()
		if err != nil {
			return ""
		}
		out = string(raw)
	}
	for _, line := range strings.Split(out, "\n") {
		if fields := strings.Fields(line); len(fields) > 0 && fields[0] == "pi" {
			return "pi"
		}
	}
	if strings.Contains(out, "claude") {
		return "claude"
	}
	return ""
}

func runPaneTitle(args []string) {
	var panePID, cmd, session string
	if len(args) > 0 {
		panePID = args[0]
	}
	if len(args) > 1 {
		cmd = args[1]
	}
	if len(args) > 2 {
		session = args[2]
	}

	prefix := session
	if inContainer() {
		prefix = containerGlyph + "  " + session
	}

	parts := []string{prefix}
	label := cmd
	switch cmd {
	case "zsh", "bash", "fish":
		label = ""
	}

	// NOTE: Inspect arguments on the pane's TTY: the process name may be Node or a version
	// number.
	if cmd == "node" || (len(cmd) > 0 && cmd[0] >= '0' && cmd[0] <= '9') {
		if tty := paneTTY(panePID); tty != "" {
			if agent := ttyAgent(tty); agent != "" {
				label = agent
			}
		}
	}

	if label != "" {
		parts = append(parts, label)
	}

	pi := piSessions()
	if pi.running > 0 {
		parts = append(parts, fmt.Sprintf("%s %d", runIcon(), pi.running))
	}
	_, waiting, approval := sessionCounts(nil)
	if badge := formatSessionBadge(false, 0, waiting+pi.waiting, approval); badge != "" {
		parts = append(parts, badge)
	}
	if len(pi.unreadWindows) > 0 {
		windows := slices.Sorted(maps.Keys(pi.unreadWindows))
		labels := make([]string, len(windows))
		for i, window := range windows {
			labels[i] = strconv.Itoa(window)
		}
		parts = append(parts, "✓ ["+strings.Join(labels, " · ")+"]")
	}
	fmt.Println(strings.Join(parts, " · "))
}
