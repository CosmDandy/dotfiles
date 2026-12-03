package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func runTmuxBadges() {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	if badges := tmuxBadges(home, time.Now()); badges != "" {
		fmt.Println(badges)
	}
}

func tmuxBadges(home string, now time.Time) string {
	dir := filepath.Join(home, ".pi", "agent", "cache", "statusline", "sessions")
	entries, _ := os.ReadDir(dir)
	oldest, newest := now.Add(-90*time.Second).UnixMilli(), now.UnixMilli()
	var running, waiting int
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
		switch record.State {
		case "running":
			running++
		case "waiting":
			waiting++
		case "idle":
		default:
			continue
		}
		if window, err := strconv.Atoi(record.Window); err == nil && window >= 0 {
			windows[window] = struct{}{}
		}
	}
	var badges strings.Builder
	if running > 0 {
		fmt.Fprintf(&badges, " · ◉ %d", running)
	}
	if waiting > 0 {
		fmt.Fprintf(&badges, " · ○ %d", waiting)
	}
	if len(windows) > 0 {
		labels := make([]string, 0, len(windows))
		for _, window := range slices.Sorted(maps.Keys(windows)) {
			labels = append(labels, strconv.Itoa(window))
		}
		badges.WriteString(" · ✓ [" + strings.Join(labels, " · ") + "]")
	}
	return badges.String()
}
