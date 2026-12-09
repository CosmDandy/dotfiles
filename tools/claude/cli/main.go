// Command claude-cli runs Claude Code and tmux hot-path helpers. Keep the subcommand I/O
// contracts stable and send diagnostics to stderr.
package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "claude-cli: missing subcommand (statusline|sessions|pane-title|opsctx|bashhint)")
		os.Exit(2)
	}

	sub := os.Args[1]
	args := os.Args[2:]

	switch sub {
	case "statusline":
		runStatusline(args)
	case "sessions":
		runSessions(args)
	case "pane-title":
		runPaneTitle(args)
	case "opsctx":
		runOpsctx(args)
	case "bashhint":
		runBashhint(args)
	default:
		fmt.Fprintf(os.Stderr, "claude-cli: unknown subcommand %q\n", sub)
		os.Exit(2)
	}
}
