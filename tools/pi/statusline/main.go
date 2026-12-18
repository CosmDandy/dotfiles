package main

import "os"

func main() {
	args := os.Args[1:]
	if len(args) > 0 && args[0] == "--tmux-badges" {
		runTmuxBadges(args[1:])
		return
	}
	runStatusline(args)
}
