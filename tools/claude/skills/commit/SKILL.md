---
name: commit
description: Stage and commit changes with a conventional commit message
model: haiku
allowed-tools: Bash(git:*), Read
disable-model-invocation: true
---

# /commit — Smart Commit

Create a conventional commit for current changes.

## Arguments

- `/commit` — auto-generate message from diff
- `/commit fix auth token refresh` — use provided hint for the message

## Workflow

1. Run `git status` and `git diff` (staged + unstaged) to understand changes.

2. If nothing is staged — stage all modified/new files relevant to the change.
   Skip files that look unrelated to the main change (ask if unclear).

3. Analyze the diff and generate a commit message:
   - Format: `type(scope): description` (conventional commits)
   - Types: `feat`, `fix`, `refactor`, `docs`, `ci`, `chore`, `test`
   - Scope: infer from changed files (e.g., `claude`, `nvim`, `git`, `tmux`)
   - Description: concise, lowercase, no period, imperative mood
   - If user provided a hint in $ARGUMENTS — use it to guide the message

4. Create the commit. Use a HEREDOC for the message:
   ```
   git commit -m "$(cat <<'EOF'
   type(scope): description
   EOF
   )"
   ```

5. Run `git status` after commit to confirm success.

6. Show: commit hash, message, files changed.

## Rules

- NEVER run `git push`
- NEVER commit `.env`, credentials, or secret files
- If changes span multiple unrelated areas — suggest splitting into separate commits
- Keep message under 72 characters
