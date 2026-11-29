---
paths:
  - "**/*.sh"
  - "**/*.bash"
  - "**/*.zsh"
  - "**/.zshrc"
  - "**/.zshenv"
  - "**/.zprofile"
  - "**/git/hooks/*"
---

# Shell Conventions

## Mandatory Checks

- Read line 1 BEFORE linting: dialect comes from the shebang, never from the extension.
  This repo genuinely mixes them — installers are zsh, hooks are bash.
- zsh shebang → `zsh -n`. bash/sh → `shellcheck -S warning`. Never the other way round:
  shellcheck parses a zsh file as bash and produces pure noise.
- Keep your own checks aligned with `tools/claude/hooks/posttooluse-lint.sh` — it decides by
  shebang too. If you change one, change both.

## Dialect

- zsh-only, breaks in bash: `${(%):-%x}` (path of the sourced file; `BASH_SOURCE` is empty
  there), `read -k`, `${(f)...}`, `setopt`, 1-indexed arrays.
- bash-only, breaks in zsh: `shopt`, `BASH_SOURCE`, `declare -A` semantics, and any reliance
  on word-splitting — zsh does not split unquoted `$var`.

## errexit

- bash scripts that must abort: `set -euo pipefail` PLUS `shopt -s inherit_errexit` — without
  it a failure inside `$(...)` is swallowed and `set -e` never fires.
- Deliberately NO `set -e` where control flow depends on non-zero exits. The hooks in
  `tools/claude/hooks/` use `set -uo pipefail` because `grep` returning 1 on "no match" must
  not kill the hook. Adding `set -e` there makes the first non-matching guard pattern abort
  the script — and the tool call then proceeds unguarded. Same for any script driven by
  `if grep`, `command -v` or `((i++))`.
- Under `pipefail` read a specific stage with `${PIPESTATUS[n]}` (zsh: `$pipestatus[n]`).
  A bare `$?` loses which side of the pipe failed — and a pipeline in an `&&` chain reports
  the LAST command's status, which silently defeats a gate like
  `check | filter && dangerous-thing`.

## Capturing Command Output

- Tools colorize even when stdout is not a tty. Real incident here: `uv tool dir --bin`
  emitted `\e[36m…\e[39m` into a captured variable, the ANSI bytes landed inside a path, and
  an MCP server failed to start with ENOENT.
- When capturing something used as a path, a number or a comparison: set `NO_COLOR=1` (plus
  an explicit `--no-color`/`--plain` where offered), then sanity-check it — `[[ -d $dir ]]`,
  `[[ -x $bin ]]` — before use.
- Better still, do not parse pretty output at all. Prefer an env override with a hardcoded
  default: `uv_bin="${UV_TOOL_BIN_DIR:-$HOME/.local/bin}"`.

## PATH in Non-Interactive Contexts

- home-manager activation runs with a MINIMAL PATH — no `/usr/bin`, no `/opt/homebrew/bin`.
  Scripts invoked from `platform/nix/home/hooks.nix` must have dependencies injected
  explicitly; they must never assume them.
- nix-darwin's `/etc/zshenv` re-runs `set-environment` for every new zsh process and wipes an
  exported PATH, so a sub-script loses `/opt/homebrew/bin`. Re-establish it (as
  `platform/common.sh` does) instead of relying on inheritance.
- launchd agents and `sudo` also start stripped: absolute paths or an explicit export.

## Idempotent Installers

- Re-runnable by construction: `mkdir -p`, `ln -sf`, `command -v x || install x`,
  `grep -q line file || echo line >> file`. Guard on the end state, not on a marker file.
- `launchctl bootout … || true` before `bootstrap`; `claude mcp remove` before
  `claude mcp add` — add does not update an existing entry.
- Headless safety: check `[[ -t 0 ]]` before `read`. With no tty, `read -k 1` returns EOF
  instantly and turns a `while true` into an infinite loop.

## Quoting and Tests

- `[[ ]]` in bash and zsh; `[ ]` only in genuine `#!/bin/sh` files.
- Quote every expansion outside `[[ ]]`; `"${arr[@]}"` never `${arr[*]}`; `${var:-}` under
  `set -u`; the right-hand side of `=~` unquoted or it becomes a literal.

## Common Mistakes

- shellcheck on a zsh file, or `zsh -n` on bash — dialect check first.
- `local x="$(cmd)"` masks cmd's exit status: `local` always returns 0. Declare, then assign.
- `cd` without `|| exit`; unquoted `$(dirname "$0")`.
- `stat -f %m f 2>/dev/null || stat -c %Y f` — the BSD-first fallback is WRONG. GNU reads
  `-f` as `--file-system` and prints a multi-line filesystem block to stdout before failing,
  so the variable ends up holding `File: "…" ID: … Type: overlayfs` plus the real number.
  In `(( now - m ))` the word `File` is then evaluated as a variable name and `set -u` kills
  the script. Put the GNU form FIRST: BSD rejects `-c` with an empty stdout and exit 1.
- Assuming a sub-script inherits the parent's PATH.

## Validation Commands

```bash
head -1 file.sh                        # dialect first
zsh -n file.sh                         # zsh shebang, *.zsh, .zshrc
shellcheck -S warning file.sh          # bash/sh only
bash -n file.sh                        # syntax-only fallback
```
