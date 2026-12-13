"""Exercise the production checkout and lifecycle against disposable local Git repos."""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONTAINER = Path('container')


def run(*args, cwd=None, ok=True):
    result = subprocess.run(args, cwd=cwd, env=env, text=True, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, timeout=25)
    if (result.returncode == 0) != ok:
        raise AssertionError((args, result.returncode, result.stdout))
    return result.stdout.strip()


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)


def commit():
    run('git', 'add', '--all', cwd=repo)  # Only the disposable fixture.
    run('git', 'commit', '-qm', 'fixture', cwd=repo)
    return run('git', 'rev-parse', 'HEAD', cwd=repo)


with tempfile.TemporaryDirectory() as directory:
    tmp = Path(directory).resolve()
    home, repo, bin_dir = tmp/'home', tmp/'origin', tmp/'bin'
    home.mkdir(); repo.mkdir(); bin_dir.mkdir()
    env = dict(os.environ, HOME=str(home), GIT_CONFIG_GLOBAL=str(tmp/'gitconfig'),
               GIT_CONFIG_NOSYSTEM='1', GIT_TERMINAL_PROMPT='0', GIT_ALLOW_PROTOCOL='file', PROFILE='devops',
               GIT_AUTHOR_NAME='Test', GIT_AUTHOR_EMAIL='test@example.org',
               GIT_COMMITTER_NAME='Test', GIT_COMMITTER_EMAIL='test@example.org',
               CONTAINER_TZ='unused', XDG_CONFIG_HOME=str(home/'.config'), XDG_STATE_HOME=str(home/'.local/state'))
    env.pop('DOTFILES_ROOT', None)
    env['PATH'] = str(bin_dir) + ':' + env['PATH']
    # Nix's optional system profile is sourced before the user profile by install.sh.
    env['TEST_PATH'] = env['PATH']
    write(home/'.nix-profile/etc/profile.d/nix.sh', 'export PATH="$TEST_PATH"\n')
    for cmd in ('nix', 'home-manager', 'sudo'):
        shim = bin_dir/cmd
        write(shim, '#!/bin/sh\necho "${0##*/} $*" >> "$HOME/calls"\n')
        shim.chmod(0o755)
    run('git', 'init', '-qb', 'main', cwd=repo)
    for file in ('install.sh', 'bootstrap/common.sh', 'bootstrap/linux-common.sh', 'bootstrap/linux.sh',
                 'platform/linux/image-key', 'platform/linux/install.sh', *(CONTAINER/name for name in
                 ('image-key', 'image-inputs', 'install.sh', 'dotfiles-provision', 'Dockerfile'))):
        (repo/file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT/file, repo/file, follow_symlinks=False)
    # An initialized local private submodule exercises identity validation without secrets.
    sub = tmp/'private'; sub.mkdir(); run('git', 'init', '-q', cwd=sub)
    write(sub/'git/includes.conf', ''); run('git', 'add', '.', cwd=sub)
    run('git', 'commit', '-qm', 'fixture identity', cwd=sub)
    run('git', 'config', '--global', 'protocol.file.allow', 'always')
    run('git', 'submodule', 'add', '-q', str(sub), 'private', cwd=repo)
    for directory in ('claude/agents', 'claude/rules', 'claude/skills', 'pi/skills'):
        shutil.copytree(ROOT/'tools'/directory, repo/'tools'/directory)
    shutil.copy2(ROOT/'tools/claude/install-resources.sh', repo/'tools/claude')
    base = commit()
    manifest = (repo/CONTAINER/'image-inputs').read_text().splitlines()
    workflow = (ROOT/'.github/workflows/devcontainer-image.yml').read_text()
    triggers = workflow.split('\non:\n', 1)[1].split('\n\n', 1)[0]
    assert re.findall(r'^  (\w+):', triggers, re.M) == ['push', 'workflow_dispatch']
    paths = re.findall(r"^      - '([^']+)'$", triggers, re.M)
    assert paths == [*manifest, '.github/workflows/devcontainer-image.yml']
    file_pattern = r'tools/pi/subagents/[\w.-]+'
    packages = (ROOT/'nix/packages.nix').read_text()
    dockerfile = (repo/CONTAINER/'Dockerfile').read_text()
    required = set(re.findall(r'\.\./(' + file_pattern + r')', packages))
    assert 'tools/pi/subagents/package.json' in required
    copied = set(re.findall(file_pattern, '\n'.join(re.findall(r'^COPY .+$', dockerfile, re.M))))
    assert required <= copied, f'Subagent files missing from Docker COPY: {sorted(required - copied)}'
    assert required <= set(manifest), f'Subagent files missing from image inputs: {sorted(required - set(manifest))}'
    key = run(repo/CONTAINER/'image-key', cwd=repo)
    for path in ('tools/pi/AGENTS.md', 'tools/pi/extensions/work-mode.ts', 'tools/pi/themes/theme.json',
                 'tools/pi/README.md', 'tools/pi/statusline/statusline_test.go', 'tools/zsh/.zshrc',
                 'nix/home/darwin.nix', 'nix/hosts/macbook-cosmdandy.nix', 'nix/hosts/macmini-codekvt.nix',
                 'nix/macos-desktop.nix', 'nix/darwin.nix', 'nix/hosts/nixos-stand/default.nix', 'tools/nvim/lua/config/keymaps.lua'):
        write(repo/path, 'live'); commit()
        assert run(repo/CONTAINER/'image-key', cwd=repo) == key, path
    # Run the real Docker checkout recipe after main has moved beyond the requested SHA.
    for url in ('https://github.com/CosmDandy/dotfiles.git', 'git@github.com:CosmDandy/dotfiles.git'):
        run('git', 'config', '--global', '--add', f'url.{repo.as_uri()}.insteadOf', url)
    env['REVISION'] = base
    recipe = (repo/CONTAINER/'Dockerfile').read_text().split('FROM base AS checkout\n')[1]
    recipe = recipe.split('RUN ', 1)[1].split('\n\n', 1)[0]
    run('sh', '-ec', recipe, cwd=home)
    clone = home/'dotfiles'
    assert run('git', 'rev-parse', 'HEAD', cwd=clone) == base
    assert run('git', 'branch', '--show-current', cwd=clone) == 'main'
    assert (home/'.dotfiles-generation').read_text().strip() == key
    write(home/'.dotfiles-profile', 'devops\n')
    for _ in range(2):
        assert 'skipping home-manager switch' in run(repo/CONTAINER/'dotfiles-provision')
        assert run('git', 'rev-parse', 'HEAD', cwd=clone) == run('git', 'rev-parse', 'HEAD', cwd=repo)
    run('bash', clone/'tools/claude/install-resources.sh', '--verify')
    assert not (home/'calls').exists() or 'home-manager switch' not in (home/'calls').read_text()
    run('git', 'remote', 'set-url', 'origin', str(tmp/'missing-origin'), cwd=clone)
    assert 'skipping home-manager switch' in run(repo/CONTAINER/'dotfiles-provision')
    run('git', 'remote', 'set-url', 'origin', repo.as_uri(), cwd=clone)
    for path in ('tools/claude/rules/git.md', 'nix/flake.lock', 'nix/packages.nix', 'nix/home/pi.nix', 'tools/pi/statusline/main.go',
                 'tools/pi/patches/vim-transcript.patch', 'tools/pi/patches/pi-runtime-policy.patch',
                 'tools/pi/patches/subagents-fingerprints.patch', 'tools/pi/knowledge/analytics.patch',
                 'tools/pi/subagents/batch-fingerprints.mjs', 'tools/pi/subagents/fleet-roster.mjs',
                 'tools/pi/subagents/execute-capacity.mjs',
                 'tools/pi/mcp.json',
                 'tools/pi/install-subagents-settings.sh', 'tools/pi/subagents/package.json',
                 'tools/pi/subagents/package-lock.json', 'tools/nvim/lua/plugins/editor/blink-cmp.lua',
                 'tools/zsh/plugins.zsh'):
        write(repo/path, 'baked'); commit()
        new_key = run(repo/CONTAINER/'image-key', cwd=repo)
        assert new_key != key, path
        key = new_key
    (home/'calls').unlink(missing_ok=True)
    message = run(repo/CONTAINER/'dotfiles-provision', ok=False)
    assert f'ghcr.io/cosmdandy/devcontainer:devops-env-{key}' in message and not (home/'calls').exists()
    legacy = clone/'platform/linux'
    assert run(legacy/'image-key', cwd=clone) == key
    assert f'devops-env-{key}' in run(legacy/'install.sh', '--prebuilt', ok=False)
    assert not (home/'calls').exists()
    write(home/'.dotfiles-generation', key)
    assert 'skipping home-manager switch' in run(legacy/'install.sh', '--prebuilt')
    write(home/'.dotfiles-profile', 'core')
    assert 'devops-env-' in run(repo/CONTAINER/'dotfiles-provision', ok=False)
    (home/'.dotfiles-generation').unlink()
    assert 'devops-env-' in run(repo/CONTAINER/'dotfiles-provision', ok=False)
    write(home/'.dotfiles-generation', 'stale')
    env['CONTAINER_TZ'] = 'UTC'
    run(clone/CONTAINER/'install.sh', '--allow-local-build')
    calls = (home/'calls').read_text()
    assert 'home-manager switch --flake' in calls and '/etc/localtime' in calls
    assert not (home/'.dotfiles-generation').exists()
    shutil.rmtree(clone/CONTAINER)
    (home/'calls').unlink()
    if Path('/etc/devcontainer-prebuilt').exists():
        run(clone/'bootstrap/linux.sh')
    else:
        run('zsh', '-fc', 'OSTYPE=linux-gnu; source "$0"', clone/'install.sh', cwd=tmp)
    calls = (home/'calls').read_text()
    assert f'home-manager switch --flake {clone}/nix#' in calls, calls
    assert '/etc/localtime' not in calls and '/etc/timezone' not in calls
    assert 'Unknown install option' in run(clone/'bootstrap/linux.sh', '--prebuilt', ok=False)
    shutil.rmtree(repo/CONTAINER)
    (repo/'platform/linux/image-key').unlink()
    legacy_install = repo/'platform/linux/install.sh'
    write(legacy_install, '#!/bin/sh\nprintf "legacy: %s\\n" "$*"\n')
    legacy_install.chmod(0o755)
    wrapper = tmp/'dotfiles-provision'
    shutil.copy2(ROOT/CONTAINER/'dotfiles-provision', wrapper)
    commit()
    assert 'refusing automatic installation' in run(wrapper, ok=False)
    legacy_key = repo/'platform/linux/image-key'
    write(legacy_key, '#!/bin/sh\n'); legacy_key.chmod(0o755)
    commit()
    assert 'legacy: --prebuilt' in run(wrapper)
    print('PASS: CI paths, exact checkout, image compatibility both ways, explicit rebuild, standalone Linux without container files')
