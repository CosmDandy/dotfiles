---
paths:
  - "**/.gitmodules"
  - "**/.gitignore"
  - "**/.gitattributes"
  - "**/.gitleaksignore"
  - "**/gitleaks.toml"
  - "**/git/hooks/*"
  - "**/tools/git/**"
---

# Git Conventions

## Submodules

Use `git submodule status` to identify submodule boundaries.

- The superproject stores a COMMIT POINTER. Editing files under a submodule changes that
  submodule's tree, not the superproject. Commit inside the submodule FIRST, then
  `git add <submodule-path>` in the superproject to bump the pointer. Always two commits.
- Push order is submodule → superproject. A pushed pointer to an unpushed submodule commit
  is a clone-breaking commit; verify with `git push --recurse-submodules=check`.
- ` m <submodule>` in `git status --short` means the submodule has uncommitted work.
  ` +<submodule>` means its checked-out commit differs from the recorded pointer — that is an
  unbumped pointer, not a change to ignore.
- Submodules track `master` while the superproject is on `main`. Don't assume a shared branch
  name, and don't `--remote`-update a submodule as a side effect of unrelated work.
- Submodule URLs are SSH, so populating them needs a key or a forwarded agent. A container
  without one gets a soft skip and no rules or skills — if they are missing, that is why.
- `private` is a private repo: never fold its pointer bump into a commit about something
  else, and never copy its contents into the public tree.

## Staging

- Stage by explicit path. `git add -A` / `.` / `-u` sweeps every submodule pointer plus stray
  local files; the PreToolUse guard asks for a reason, and the reason is rarely good.
- Before every commit: `git status --short`, then `git diff --cached --stat`, and read the
  `-Subproject commit …` lines specifically.
- Add untracked files by name, never by wildcarding a directory.

## Commits

- Conventional commits, scope = area: `feat(nix):`, `fix(zsh):`, `ci(lint):`,
  `chore(private):`. Match the language of surrounding history.
- Branch naming: `feature/<name>`, `fix/<name>`, `hotfix/<name>`.
- One logical change per commit. A pointer bump that is not part of the feature is its own
  `chore(<name>): бамп сабмодуля`.
- Commit only when asked. Check the current branch first — work has landed on the wrong
  branch here before. `--amend` only on unpushed commits.
- The pre-commit hook runs gitleaks and hard-fails when the binary is missing; that is
  deliberate, because a silent skip once made unscanned commits look scanned. The escape
  hatch is the hook's own skip variable, never `--no-verify`.
- gitleaks `protect --staged` is deprecated since 8.19; the current spelling is
  `gitleaks git --pre-commit --staged`, or `git diff --cached | gitleaks stdin`.

## Never

- `push --force` — `--force-with-lease` instead, and not on `main`.
- `reset --hard`, `clean -fd`, `checkout -- .`, `restore .`, `branch -D`. Each can destroy
  uncommitted submodule work that nothing else tracks.
- Rebasing a pushed branch; rewriting history on `main`.

## GitHub / GitLab

- `gh` for GitHub, `glab` for GitLab. Never curl, never raw REST, and prefer them over MCP
  servers.
- Pull requests are DISABLED on this repo — `gh pr create` returns 404. Deliver on a branch
  and merge locally; do not retry the PR.
- Where MRs exist: squash merge to `main`, `glab mr create --fill`. Merges are confirm-gated.
- Diagnose CI with tools, not guesses: `gh run list`, `gh run view --log-failed`,
  `glab ci status`, `glab ci trace`.
