package main

import "os"

func main() {
	args := os.Args[1:]
	if len(args) == 1 && args[0] == "--tmux-badges" {
		runTmuxBadges()
		return
	}
	runStatusline(args)
}
