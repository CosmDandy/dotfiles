package main

// Read the local Claude session registry, which includes foreground and background sessions. An
// idle background job counts as waiting; the title omits running counts and color.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const permissionWait = "permission prompt"

// Use terminal palette slots so session badges follow either Solarized variant.
const (
	runColour     = 6
	waitColour    = 3
	approveColour = 1
)

func envOr(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return fallback
}

func runIcon() string     { return envOr("CLAUDE_RUN_ICON", "◉") }
func waitIcon() string    { return envOr("CLAUDE_WAIT_ICON", "○") }
func approveIcon() string { return envOr("CLAUDE_APPROVE_ICON", "\U000F033E") }

// Tests select the session directory through HOME.
func sessionsDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude", "sessions")
}

// Only a missing PID is dead; permission errors still indicate a live process.
func alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	if err == nil {
		return true
	}
	if err == syscall.ESRCH {
		return false
	}
	return true // EPERM or anything else: something is running under that pid
}

// Exclude the current session. An omitted self ID matches only an absent or null session ID,
// not an empty string.
func sessionCounts(selfID *string) (running, waiting, approval int) {
	dir := sessionsDir()
	entries, err := os.ReadDir(dir) // ReadDir already sorts by name, like sorted(scandir(), key=name)
	if err != nil {
		return 0, 0, 0
	}

	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}

		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.UseNumber()
		var data map[string]any
		if err := dec.Decode(&data); err != nil {
			continue
		}

		// Ignore prewarmed and parked sessions; check PIDs for stale entries.
		kind, _ := data["kind"].(string)
		if kind != "interactive" && kind != "bg" {
			continue
		}
		if spare, ok := data["spare"].(bool); ok && spare {
			continue
		}
		if pj, ok := data["parkedJobId"]; ok && pj != nil {
			continue
		}
		sessionIDVal, hasSessionID := data["sessionId"]
		if selfID == nil {
			if !hasSessionID || sessionIDVal == nil {
				continue
			}
		} else if hasSessionID {
			if sid, ok := sessionIDVal.(string); ok && sid == *selfID {
				continue
			}
		}

		pidNum, ok := data["pid"].(json.Number)
		if !ok {
			continue
		}
		// Require integer JSON PID syntax; fractional and exponent forms do not qualify.
		if strings.ContainsAny(pidNum.String(), ".eE") {
			continue
		}
		pid64, err := strconv.ParseInt(pidNum.String(), 10, 64)
		if err != nil || !alive(int(pid64)) {
			continue
		}

		status, _ := data["status"].(string)
		waitingFor, _ := data["waitingFor"].(string)
		switch {
		case waitingFor == permissionWait:
			approval++
		case status == "waiting":
			waiting++
		case status == "busy":
			running++
		case status == "idle" && kind == "bg":
			waiting++
		}
	}

	return running, waiting, approval
}

type piSessionSummary struct {
	running, waiting int
	unreadWindows    map[int]struct{}
}

// Pi publishes one heartbeat per interactive runtime, including idle panes.
func piSessions() (summary piSessionSummary) {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	dir := filepath.Join(home, ".pi", "agent", "cache", "statusline", "sessions")
	entries, _ := os.ReadDir(dir)
	now := time.Now().UnixMilli()
	for _, e := range entries {
		pid, err := strconv.Atoi(strings.TrimSuffix(e.Name(), ".json"))
		if err != nil || pid <= 0 || e.Name() != strconv.Itoa(pid)+".json" {
			continue
		}
		var record struct {
			PID    int
			At     int64
			State  string
			Window string
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil || json.Unmarshal(raw, &record) != nil || record.PID != pid || record.At < now-90000 || record.At > now || !alive(pid) {
			continue
		}
		switch record.State {
		case "idle":
		case "running":
			summary.running++
		case "waiting":
			summary.waiting++
		default:
			continue
		}
		if window, err := strconv.Atoi(record.Window); err == nil && window >= 0 {
			if summary.unreadWindows == nil {
				summary.unreadWindows = make(map[int]struct{})
			}
			summary.unreadWindows[window] = struct{}{}
		}
	}
	return
}

// Bare badges show waiting and approval without color; full badges also show running.
func sessionBadge(full bool, selfID *string) string {
	running, waiting, approval := sessionCounts(selfID)
	pi := piSessions()
	return formatSessionBadge(full, running+pi.running, waiting+pi.waiting, approval)
}

func formatSessionBadge(full bool, running, waiting, approval int) string {
	type part struct {
		icon   string
		number int
		colour int
	}
	parts := []part{
		{waitIcon(), waiting, waitColour},
		{approveIcon(), approval, approveColour},
	}
	if full {
		parts = append([]part{{runIcon(), running, runColour}}, parts...)
	}

	var out []string
	for _, p := range parts {
		if p.number <= 0 {
			continue
		}
		piece := fmt.Sprintf("%s %d", p.icon, p.number)
		if full {
			piece = fmt.Sprintf("\x1b[38;5;%dm%s\x1b[0m", p.colour, piece)
		}
		out = append(out, piece)
	}

	return strings.Join(out, " ")
}

func runSessions(args []string) {
	full := len(args) > 0 && args[0] == "full"
	var selfID *string
	if len(args) > 1 {
		selfID = &args[1]
	}
	badge := sessionBadge(full, selfID)
	if badge != "" {
		fmt.Print(badge)
	}
}
