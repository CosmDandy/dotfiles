#!/bin/sh
# Sound only on StopFailure; leave permission notifications to the harness and ordinary tool
# failures silent.
#
#
# Fails quietly by design: a hook that cannot make a sound must not break the turn.

set -u

[ -f /System/Library/Sounds/Basso.aiff ] || exit 0
afplay /System/Library/Sounds/Basso.aiff >/dev/null 2>&1 &

exit 0
