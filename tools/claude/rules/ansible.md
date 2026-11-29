---
paths:
  - "**/playbooks/**"
  - "**/roles/**"
  - "**/ansible/**"
  - "**/inventory/**"
  - "**/inventories/**"
  - "**/group_vars/**"
  - "**/host_vars/**"
  - "**/site.yml"
  - "**/playbook*.yml"
  - "**/*.ansible.yml"
  - "**/*.j2"
  - "**/requirements.yml"
  - "**/ansible.cfg"
  - "**/molecule/**"
---

# Ansible Conventions

## Mandatory Checks

- `ansible-lint --profile production` before commit; `--profile moderate` while iterating.
  Not installed? `uvx ansible-lint` brings its own core. If you cannot run it at all, say
  so — never report a play as clean on the strength of reading it.
- `ansible-playbook … --check --diff` before a real run. In check mode `command`/`shell`
  tasks are SKIPPED: mark read-only ones `check_mode: false` + `changed_when: false`, or
  the dry-run collapses on tasks that depend on their `register`.
- Idempotency is proven by a second run reporting `changed=0`, not by reading the code.
- Managed nodes need Python >= 3.9 (raised in core 2.20); control node >= 3.12.

## Templating (core 2.19+)

Breaking changes that a model tends to write confidently and wrongly:

- `when` requires a boolean. `when: some_string` → "Conditionals must have a boolean
  result". Write a predicate: `| length > 0`, `is truthy`, `| bool`.
- No `{{ }}` inside an expression: `that: 1 + {{ x }} == 2` → "Template delimiters are not
  supported in expressions". Reference the variable directly.
- `omit` no longer leaks from templating a `loop` item into the task — put
  `{{ item.x | default(omit) }}` on the task parameter itself.
- A template returning `None` no longer becomes an empty string; `range()` needs `| list`
  to leave a template; dict keys in module results must be strings.
- A `become` timeout is now an unreachable error: `ignore_errors` will not catch it, use
  `ignore_unreachable`.
- Only strings from trusted sources get templated. A string that arrived from module output
  or an API silently does not render — debug with
  `_ANSIBLE_TEMPLAR_UNTRUSTED_TEMPLATE_BEHAVIOR=error`.
- `async_status`: `started`/`finished` are no longer booleans — `until: job is finished`.

## Modules

- FQCN for every module and plugin: `ansible.builtin.*` for builtins, the full collection
  name otherwise (`community.general.*`, `community.sops.*`). The production profile fails
  on `fqcn[action-core]`; `fqcn[deep]` is only a warning by default.
- `command`/`shell` need `creates`/`removes` or `changed_when` — otherwise every run reports
  changed and idempotency cannot be verified.

## Secrets

- Secrets here are sops+age, NOT ansible-vault: `vars_plugins_enabled =
  community.sops.sops,host_group_vars` in ansible.cfg, `group_vars/**/secrets.sops.yaml`
  decrypted automatically, `community.sops` pinned in requirements.yml.
- Why this way: sops encrypts values rather than the whole file, so `git diff` shows which
  field changed without revealing values.
- ansible-vault only where the sops plugin is not wired up. Do not invent a third scheme.

## Collections and Inventory

- `ansible-galaxy collection install -r requirements.yml` does NOT upgrade what is already
  installed — pass `--upgrade`. Pin versions in requirements.yml.
- The Galaxy v2 API was removed in core 2.20 — self-hosted galaxy servers and old URLs need
  v3.
- Dynamic inventory through plugins (YAML with a `plugin:` key), not scripts. Verify what
  Ansible actually sees rather than what the file implies: `ansible-inventory -i … --graph`.

## Validation Commands

```bash
ansible-lint --profile production        # or: uvx ansible-lint --profile production
ansible-playbook playbook.yml --syntax-check
ansible-playbook playbook.yml --check --diff
ansible-inventory -i inventory --graph
yamllint .
# idempotency: run the playbook twice; the second run must report changed=0
# roles with molecule/: molecule test    (its idempotence step does this for you)
```
