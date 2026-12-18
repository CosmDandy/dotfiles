---
description: Merge the current branch into main, push main, and delete merged work branches locally and remotely
argument-hint: "[scope]"
---
Publish only the current branch to `main` in this repository. Scope for uncommitted changes: ${@:-the current task}. Follow repository rules and preserve signing and hooks.

1. Record the starting branch before switching. Inspect status, both diffs, untracked files, worktrees, and remotes. Confirm the push destination (normally `origin`), fetch it, and inventory local and live remote heads by name and SHA. Stop on detached HEAD, ambiguous destination, missing remote `main`, or an unfinished Git operation.
2. If needed, make a scoped Conventional Commit on the starting branch. Stage only explicit paths confirmed in status and review the index. Ask about mixed or unrelated staged changes. Never stash, discard, or publish unrelated work. Record the final source SHA even if there is nothing to commit.
3. Review all commits to publish, including any local-only commits on `main`. Stop for unexpected changes or secrets. Use a clean `main` checkout, fast-forward it to the fetched base if behind, then merge the recorded source tip if not already contained. If the starting branch was `main`, skip the self-merge. Do not integrate other branches. Stop on divergence of local and remote main or unresolved conflicts. Never squash, rebase, or rewrite history.
4. Review the result, run relevant checks and verify source ancestry. Dry-run then push only `refs/heads/main:refs/heads/main` without force. Verify the live remote main SHA equals the tested local main. If already equal, proceed directly to cleanup. On failure, delete nothing.

Cleanup is mandatory, even if nothing needed committing, merging or pushing.

5. Recheck all local and destination branches, including previously merged ones. Delete every redundant work branch on each side independently. Require an unchanged tip and a successful `git merge-base --is-ancestor <tip> <verified-main-sha>`. Never delete main, default, protected, shared, long-lived, unmerged or newly moved branches. Switch the starting checkout to main when safe. Remove only clean, disposable worktrees owned by this task. Keep active, dirty or locked worktrees and their branches.
6. Show the deletion list. For each eligible remote branch, dry-run then repeat `git push --force-with-lease=refs/heads/<name>:<checked-sha> <remote> :refs/heads/<name>`. Use the exact lease for deletion only. Recheck eligible local tips and delete them from main with `git branch -d -- <name>`. Never force a refused deletion or retry against a changed tip. Continue with independent candidates.
7. Verify local branches, live remote heads, worktrees and `git status -sb`. Report the published SHA, checks, deleted branches on each side and every remaining branch with its reason. Report incomplete cleanup explicitly.
