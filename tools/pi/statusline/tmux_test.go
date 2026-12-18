package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTitleSuffix(t *testing.T) {
	for _, tc := range []struct{ app, badge, want string }{
		{paneApp("zsh", ""), "", ""},
		{paneApp("bash", ""), "○ 3", " · ○ 3"},
		{paneApp("nvim", ""), "", " · nvim"},
		{agentName("node", "-zsh\npi    \n"), "○ 3 5 7", " · pi · ○ 3 5 7"},
		{agentName("node", "node app.js"), "", " · node"},
		{agentName("2.1.0", "/bin/claude"), "", " · claude"},
	} {
		if got := titleSuffix(tc.app, tc.badge); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
	}
}

func TestTmuxBadges(t *testing.T) {
	home := t.TempDir()
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	dir := filepath.Join(home, ".pi", "agent", "cache", "statusline", "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(filenamePID, recordPID int, age time.Duration, state, window string) {
		t.Helper()
		body := fmt.Sprintf(`{"pid":%d,"at":%d,"state":%q,"window":%q}`, recordPID, now.Add(-age).UnixMilli(), state, window)
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%d.json", filenamePID)), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want string) {
		t.Helper()
		if got := windowBadge(home, now); got != want {
			t.Fatalf("badges: got %q; want %q", got, want)
		}
	}
	pid := os.Getpid()
	check("")
	write(pid, pid, 0, "running", "10")
	check("")
	write(pid, pid, 0, "idle", "10")
	write(1, 1, 0, "waiting", "2")
	write(1<<30, 1<<30, 0, "idle", "1")
	check("○ 2 10")
	write(pid, pid, 0, "idle", "2")
	check("○ 2")
	write(1, 1, 91*time.Second, "idle", "3")
	check("○ 2")
	write(1, 1, -time.Second, "waiting", "3")
	write(pid, pid, 0, "idle", "")
	check("")
	write(pid, 1, 0, "idle", "4")
	write(1, 1, 0, "unknown", "0")
	check("")
	write(1, 1, 0, "waiting", "session:0")
	check("")
	write(1, 1, 0, "idle", "0")
	check("○ 0")
}
