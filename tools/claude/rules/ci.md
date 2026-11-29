---
paths:
  - "**/.github/workflows/*.yml"
  - "**/.github/workflows/*.yaml"
  - "**/.github/actions/**"
  - "**/action.yml"
  - "**/.gitlab-ci.yml"
  - "**/*.gitlab-ci.yml"
  - "**/.gitlab/ci/**"
---

# CI Conventions

## Mandatory Checks

- GitHub Actions, after ANY edit: `zizmor .github/workflows/` for security (injection,
  excessive permissions, unpinned uses, credential persistence) and `actionlint` for
  expression and syntax correctness. They cover different failure classes; run both. If a
  binary is missing, `nix run nixpkgs#actionlint` works without installing anything.
- GitLab: `glab ci lint` (`--dry-run` simulates pipeline creation, `--ref <branch>` sets the
  branch context).
- Never validate a workflow by pushing repeatedly.

## Pinning (GitHub)

- Third-party actions pinned to a full 40-character commit SHA with a trailing `# vN`
  comment. Tags are mutable — the tj-actions compromise moved a tag under thousands of repos.
- Pin runners too: `runs-on: ubuntu-24.04`, not `ubuntu-latest`; the label moves mid-quarter
  and takes the toolchain with it.
- Installing a tool from a release tarball: verify with `sha256sum -c` rather than trusting
  one more third-party action.

## Permissions and Secrets (GitHub)

- Explicit workflow-level `permissions:` at the narrowest set (`contents: read` as the
  floor); widen per job, never at the top.
- NEVER interpolate `${{ github.event.* }}` or `${{ inputs.* }}` into a `run:` block. Pass
  through `env:` and reference `"$VAR"`. Direct interpolation is injection at
  template-expansion time, before the shell ever sees quoting.
- `actions/checkout` with `persist-credentials: false` unless the job actually pushes;
  otherwise the token stays in `.git/config` for every later step.
- Never `pull_request_target` (or `workflow_run`) combined with a checkout of the PR head.
- `GITHUB_TOKEN` cannot administer user-owned packages — that needs a classic PAT. If a
  workflow uses one, it is not an oversight to simplify away.
- Secrets live in job or step `env:`, are never echoed, and are unavailable in `if:`.

## Triggers, Matrix, Caching

- `workflow_dispatch` on anything non-trivial, and guard production-mutating jobs with
  `if: github.ref == 'refs/heads/main'` — dispatch can fire from any branch.
- Destructive maintenance workflows take a `dry_run` input defaulting to TRUE.
- `paths:` filters to keep runs meaningful; `concurrency:` with `cancel-in-progress: false`
  wherever a slow older run could overwrite a mutable tag.
- A matrix `include:` entry whose keys are absent from the base matrix applies to EVERY
  combination, and a later entry overwrites an earlier one. Key the include on an existing
  axis to bind it. `fail-fast: false` when each cell is an independent signal.
- `schedule` is disabled after 60 days of repository inactivity — never make correctness
  depend on it alone.
- Cache keys include a lockfile hash. Never restore, in a privileged job, a cache that an
  unprivileged workflow can write: Actions caches cross branch boundaries by design. Where
  inputs are already fully pinned (`flake.lock`), skip caching — the upstream binary cache
  is the cache.

## GitLab Specifics

- `rules:` only. `only`/`except` are deprecated and unmaintained.
- `rules: changes` evaluates TRUE in scheduled, tag and manual pipelines — there is no push
  event to diff against. Always pair it with
  `if: $CI_PIPELINE_SOURCE == "merge_request_event"`, plus `compare_to:` for MR diffs.
- `interruptible: true` and a `workflow: rules:` block to avoid duplicate branch and MR
  pipelines.
- `needs:` for a real DAG; `needs: [{job: x, artifacts: false}]` to order without downloading.
- Cloud auth through `id_tokens` (OIDC), not long-lived tokens in CI variables. Variables:
  masked AND protected. Masking is display-only — a script can still leak the value.
- Artifacts: explicit `paths`, short `expire_in`, `when: on_failure` for logs. Artifacts pass
  build outputs between jobs; `cache:` is for dependencies. Never upload the whole workspace.

## Common Mistakes

- Adding an action by tag "just for now".
- Widening top-level `permissions:` to unblock one job.
- `${{ }}` inside `run:`.
- A matrix `include:` sharing no key with the base matrix — it silently collapses.
- `rules: changes` without an `if:` guard.
- Editing a workflow without running zizmor, actionlint or `glab ci lint`.

## Validation Commands

```bash
zizmor .github/workflows/              # security lint
actionlint                             # or: nix run nixpkgs#actionlint
yamllint -d relaxed .github/workflows/
glab ci lint --dry-run
gh run list --limit 5 && gh run view --log-failed
```
