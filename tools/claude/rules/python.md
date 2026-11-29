---
paths:
  - "**/*.py"
  - "**/*.pyi"
  - "**/pyproject.toml"
  - "**/uv.lock"
  - "**/.python-version"
  - "**/requirements*.txt"
---

# Python Conventions

## Mandatory Checks

- Reach the tooling through uv, not through PATH: `uvx ruff`, `uvx mypy`, `uv run pytest`.
  `ruff` and friends are not necessarily installed system-wide, and a bare `ruff check` then
  dies with command-not-found.
- Done means: `uvx ruff check --fix .`, `uvx ruff format .`, and `uv run pytest -q` where
  tests exist. Editing a `.py` and moving on is not done.
- Ad-hoc code outside a project is not saved: run it from stdin with `uv run - <<'PY'`,
  dependencies declared in the header (`# /// script`, `# dependencies = ["requests"]`,
  `# ///`). Save a file with the same header only when it will run again. Stdlib-only only
  when that is plainly simpler.

## uv-First

- No `pip install`, no `python -m venv`, no manual venv activation. `uv add` / `uv remove` to
  change dependencies, `uv sync` to materialise, `uv run <cmd>` to execute — `uv run` locks
  and syncs first, so it cannot run against a stale environment.
- Run from anywhere with `uv run --project <dir>` rather than `cd`-ing and hoping.
- One-off tool: `uvx <tool>`. A tool invoked repeatedly from a script or config:
  `uv tool install` — `uvx` re-resolves the package on every start, which means a network
  dependency and a broken new major landing silently.
- Never parse `uv tool dir --bin` for a path: it emits ANSI colour even when captured. Use
  `${UV_TOOL_BIN_DIR:-$HOME/.local/bin}`.

## Lockfile Discipline

- `uv.lock` is committed, cross-platform, and never hand-edited. Regenerate with `uv lock` or
  `uv add`.
- Reproducible install: `uv sync --locked` — it errors if the lock is stale with respect to
  `pyproject.toml`. `--frozen` skips that validation and uses the lock blindly; only when
  that is what you want.
- `uv lock --check` answers "is the lock current?" without changing anything.
- A plain `uv sync` in an installer is deliberate where a fresh machine may legitimately
  re-lock. Don't harden it to `--locked` without also committing to bumping the lock on every
  dependency change.
- `.venv` stays inside the project directory and gitignored; relocate only through
  `UV_PROJECT_ENVIRONMENT`.

## Project Layout

- `pyproject.toml` is the only config surface: no `setup.py`, no `setup.cfg`, no
  `requirements.txt`, no `.flake8`.
- Dev dependencies in `[dependency-groups] dev` (PEP 735) — uv installs that group by default
  and it never ships to consumers. `[project.optional-dependencies]` is for real user-facing
  extras.
- Keep `requires-python` truthful against the syntax actually used.
- Put tool configuration in the project's `pyproject.toml` (`[tool.ruff]`,
  `[tool.pytest.ini_options]`) rather than passing flags ad hoc at the call site.

## Lint and Types

- `ruff` is linter AND formatter: `ruff format` replaces black and isort. Never add black.
- Configure `[tool.ruff.lint] select` explicitly — relying on defaults means the rule set
  shifts under you on upgrade.
- Type checking: `uvx mypy --strict` on new code. `ty` is much faster but still pre-1.0 and
  flags unannotated bodies mypy skips — not a migration target yet.

## Common Mistakes

- Editing a `.py` and assuming something linted it.
- `uv pip install` inside a project that has a lockfile — desyncs the environment from
  `uv.lock`.
- Bare `python` / `python3` for project code: picks up an interpreter without project deps.
- Blocking I/O (`httpx.Client`, `asyncio.run`) inside an already-running event loop, e.g. in
  an MCP server handler.

## Validation Commands

```bash
uvx ruff check --fix . && uvx ruff format .
uvx mypy --strict <package>
uv run pytest -q
uv lock --check                # lockfile current?
uv sync --locked               # reproducible install
uv tree                        # resolved dependency graph
```
