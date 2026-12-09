#!/bin/bash

# @raycast.schemaVersion 1
# @raycast.title Disable Work Profile
# @raycast.mode silent

# @raycast.icon 🤖

# @raycast.author CosmDandy

# Leave apps used outside work running.
# NOTE: An already-stopped app should not make Raycast report failure.
pkill -f "Microsoft Teams" || true
killall Calendar || true
killall Mail || true
killall Obsidian || true
killall Claude || true
