---
description: Merge all local and remote work branches into main, push main, and delete merged branches on both sides
---
Consolidate this repository's work branches into `main`. Follow repository rules and preserve signing and hooks.

1. Inspect status, worktrees and remotes. Confirm one push destination (normally `origin`), fetch it, and inventory all local and live remote heads by full ref and SHA. Include local-only and remote-only branches. Never treat symbolic HEAD, tags, stashes, submodules or other remotes as sources. Stop on ambiguous destination, missing remote `main` or unfinished Git operations.
2. Review unpublished commits, diffs, staged and untracked files in each relevant worktree. Commit intended pending work on its own branch using explicit paths confirmed in status, reviewed staged diffs and Conventional Commits. Never disturb another active checkout. Exclude secrets. Ask about unclear ownership, shared or long-lived branches and mixed changes before publishing. Never stash or discard work.
3. Record final source SHAs, keeping both tips when local and remote names coincide. Use a clean `main` checkout. Fast-forward it to the fetched base if behind; stop if local and remote main diverge. Merge every outstanding source tip in dependency order, skipping only tips already reachable from main. Do not squash, rebase or rewrite history. Stop on unresolved conflicts; never publish a partial integration.
4. Review the combined diff, run relevant checks and verify every source SHA is an ancestor of the result. Dry-run then push only `refs/heads/main:refs/heads/main` without force. Verify the live remote main SHA equals the tested local main. If already equal, proceed directly to cleanup. On failure, delete nothing.

Cleanup is mandatory, even if nothing needed committing, merging or pushing.

5. Recheck all local and destination branches, including previously merged ones. Delete every redundant work branch on each side independently. Require an unchanged tip and a successful `git merge-base --is-ancestor <tip> <verified-main-sha>`. Never delete main, default, protected, shared, long-lived, unmerged or newly moved branches. Switch the starting checkout to main when safe. Remove only clean, disposable worktrees owned by this task. Keep active, dirty or locked worktrees and their branches.
6. Show the deletion list. For each eligible remote branch, dry-run then repeat `git push --force-with-lease=refs/heads/<name>:<checked-sha> <remote> :refs/heads/<name>`. Use the exact lease for deletion only. Recheck eligible local tips and delete them from main with `git branch -d -- <name>`. Never force a refused deletion or retry against a changed tip. Continue with independent candidates.
7. Verify local branches, live remote heads, worktrees and `git status -sb`. Report the published SHA, checks, deleted branches on each side and every remaining branch with its reason. Report incomplete cleanup explicitly.
