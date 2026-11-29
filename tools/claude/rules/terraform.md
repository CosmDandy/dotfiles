---
paths:
  - "**/*.tf"
  - "**/*.tfvars"
  - "**/*.tfvars.json"
  - "**/*.tftest.hcl"
  - "**/*.tfmock.hcl"
  - "**/*.tofu"
  - "**/terraform/**"
---

# Terraform Conventions

## Mandatory Checks

- Validate without credentials and without state:
  `terraform init -backend=false && terraform validate`.
- `terraform plan -out=tfplan` before apply; apply from the saved plan rather than replanning.
- `terraform fmt -recursive` — covers `.tf`, `.tfvars` and `.tftest.hcl`.
- Check the CLI exists before describing its output. If it is not installed here, say so —
  never narrate a plan you did not run.
- Establish the engine (terraform or tofu) and stay on it; never mix state between them.

## State and Secrets

- S3 backend: `use_lockfile = true` (native conditional writes). `dynamodb_table` is
  deprecated since 1.11 — do not create a lock table in new code.
- `sensitive = true` does NOT protect state: the value sits in state and in the plan as clear
  text. For real secrets use ephemeral variables and resources (1.10) or write-only arguments
  (1.11) — those reach neither state nor plan. Write-only needs provider support and a paired
  version argument.
- Secrets arrive as `TF_VAR_*` exported from sops through `.envrc`, via a `use_sops` helper
  defined in the repository's own ROOT `.envrc` and pulled in by `source_up`. Never define it
  in a personal `~/.config/direnv/direnvrc`: `.envrc` files are committed, so for everyone
  else the helper is missing, direnv aborts the file and exports nothing — and terraform then
  runs without `TF_VAR_*` instead of failing. Never put a secret in `*.tfvars`.

## Refactoring and Removal

- Move an address with a `moved` block in code, not `terraform state mv`: it lands in review
  and applies in every environment. `moved` works only within a single state — across states
  it is still state mv, or import plus rm.
- To stop managing a resource without destroying it:
  `removed { from = … lifecycle { destroy = false } }`. The flag is mandatory, and `true`
  really deletes. Simply deleting the resource block means destroy.
- A refactor-only plan must show zero to create and zero to destroy. Do not mix a move with a
  configuration change in one apply.

## Checks in Code

- `check` blocks do NOT fail an apply — they only warn. To block, use `precondition` /
  `postcondition`, or `validation` on the variable.
- `terraform test`: `run` defaults to `command = apply`, so a test stands up real
  infrastructure. A unit test is `command = plan` plus `mock_provider`, with shared data in
  `.tfmock.hcl`.
- Feature floors: `check` 1.5, `test` 1.6, `removed` 1.7, ephemeral 1.10, write-only 1.11.
  Cross-check against `required_version` — otherwise the config will not even parse.

## Operations

- `-target` only to dig out of a failure, or when terraform itself suggested it. A full plan
  afterwards is mandatory.
- Drift: `terraform plan -detailed-exitcode` — exit code 2 means differences exist.
  `-refresh-only` pulls reality into state; apply it deliberately, never blind.
- Commit `.terraform.lock.hcl` carrying hashes for every platform you build on:
  `terraform providers lock -platform=darwin_arm64 -platform=linux_amd64 -platform=linux_arm64`.
  A lock holding one platform's hashes fails `init` on the others — which is the normal case
  when the same repo is used from a workstation and from Linux containers or CI.

## Validation Commands

```bash
terraform fmt -recursive
terraform init -backend=false && terraform validate
terraform plan -out=tfplan             # -detailed-exitcode to test for drift
tflint --init && tflint --recursive    # provider rules need a plugin block in .tflint.hcl
trivy config .                         # tfsec is dead; its checks moved here
```
