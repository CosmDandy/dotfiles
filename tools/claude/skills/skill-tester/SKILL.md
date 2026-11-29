---
name: skill-tester
description: Evaluate whether a Claude skill triggers for the intended requests and delivers its documented result.
model: opus
disable-model-invocation: true
---

Use `$ARGUMENTS` as the name of an installed skill under `~/.claude/skills/`.

1. Collect the names and descriptions of the installed skills. Write 8–10 realistic positive requests and as many near misses in the user's language. Record the expected choice before running each case.
2. Give a fresh subagent only the descriptions and one request. Ask it to select one skill or none, with a reason. Report expected and actual choices separately for positive and negative cases. This tests descriptions in isolation, not live session routing.
3. Read the target skill and its references. Report broken links. Define observable pass criteria for its required steps, outputs and prohibitions. Exercise one typical and one or two edge cases in a disposable fixture; do not perform external side effects.
4. Report counts, misses, behavior checks and proposed fixes. Do not edit the skill.
