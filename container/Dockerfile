# Devops inherits core so clients can reuse the same layers. Collect Nix garbage in the
# switch layer: deleting it later would hide build dependencies without freeing space.

# ubuntu-24.04, pinned by the multi-arch index digest
FROM mcr.microsoft.com/devcontainers/base@sha256:d94c97dd9cacf183d0a6fd12a8e87b526e9e928307674ae9c94139139c0c6eae AS base

ENV TZ=Europe/Moscow \
    LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8

# Rename the base user before switching users to preserve UID 1000 for bind mounts and /nix.
# Rename the sudoers entry too; usermod does not update it.
RUN usermod -l cosmdandy -d /home/cosmdandy -m vscode \
  && groupmod -n cosmdandy vscode \
  && sed -i 's/^vscode /cosmdandy /' /etc/sudoers.d/vscode \
  && mv /etc/sudoers.d/vscode /etc/sudoers.d/cosmdandy \
  && apt-get update \
  && apt-get install -y --no-install-recommends zsh python3-pip python3-venv locales \
  && rm -rf /var/lib/apt/lists/* \
  && echo 'en_US.UTF-8 UTF-8' > /etc/locale.gen \
  && locale-gen \
  && update-locale LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 \
  && ln -sf "/usr/share/zoneinfo/$TZ" /etc/localtime \
  && echo "$TZ" > /etc/timezone \
  && chsh -s /usr/bin/zsh cosmdandy \
  # NOTE: the same PATH as ENV below, duplicated on purpose. devpod runs
  # lifecycle hooks through su, which resets the environment to the system
  # default and drops the image's ENV along with ~/.nix-profile/bin. Nothing
  # restores it at that point: ~/.zprofile points into ~/dotfiles, which is
  # removed below and reappears only after the hooks. /etc/zsh/zshenv is read by
  # every zsh, including `zsh -c`, and ignores dangling symlinks in $HOME.
  # Without it `postCreateCommand: npm ci` exits 127 with npm present.
  && printf '%s\n' \
       'if [[ -d "$HOME/.nix-profile/bin" && ":$PATH:" != *":$HOME/.nix-profile/bin:"* ]]; then' \
       '  export PATH="$HOME/.nix-profile/bin:$PATH"' \
       'fi' >> /etc/zsh/zshenv \
  && mkdir -m 0755 /nix && chown cosmdandy:cosmdandy /nix \
  # marker for .devcontainer/setup.sh: system prep is already in the image
  && echo prebuilt > /etc/devcontainer-prebuilt

USER cosmdandy
ENV USER=cosmdandy \
    HOME=/home/cosmdandy
WORKDIR /home/cosmdandy

# USER does not set devcontainers' remoteUser. Repositories without devcontainer.json
# rely on this label for the login user and provisioning hook. Mount only Pi session data.
LABEL devcontainer.metadata='[{"remoteUser":"cosmdandy","onCreateCommand":"/usr/local/bin/dotfiles-provision","mounts":["type=volume,source=pi-sessions-${devcontainerId},target=/home/cosmdandy/.pi/agent/sessions"]}]'

# The image has no systemd to supervise a Nix daemon. Skip channels: the flake pins nixpkgs.
RUN curl -fsSL https://releases.nixos.org/nix/nix-2.33.1/install -o /tmp/nix-install \
  && echo "2bbe0d388d1bee5ee60ed67b844f428b6031a1b7c42d7d03319ad7133867290d  /tmp/nix-install" | sha256sum -c - \
  && sh /tmp/nix-install --no-daemon --no-channel-add \
  && rm /tmp/nix-install \
  && mkdir -p "$HOME/.config/nix" \
  && echo "experimental-features = nix-command flakes" >> "$HOME/.config/nix/nix.conf"

ENV PATH=/home/cosmdandy/.nix-profile/bin:$PATH

COPY --chown=cosmdandy:cosmdandy nix /opt/dotfiles/nix
# The flake builds the Go hooks from these two trees (packages claude-guard and
# claude-cli, src = ../tools/claude/…) into home.packages; /opt/dotfiles is a
# plain path, not a git checkout, so nothing outside what is COPYed exists for it.
COPY --chown=cosmdandy:cosmdandy tools/claude/guard /opt/dotfiles/tools/claude/guard
COPY --chown=cosmdandy:cosmdandy tools/claude/cli /opt/dotfiles/tools/claude/cli
# Pi's renderer is built by the flake; its public resources seed the live config.
COPY --chown=cosmdandy:cosmdandy tools/claude/agents /opt/dotfiles/tools/claude/agents
COPY --chown=cosmdandy:cosmdandy tools/claude/rules /opt/dotfiles/tools/claude/rules
COPY --chown=cosmdandy:cosmdandy tools/claude/skills /opt/dotfiles/tools/claude/skills
COPY --chown=cosmdandy:cosmdandy tools/pi/skills /opt/dotfiles/tools/pi/skills
COPY --chown=cosmdandy:cosmdandy tools/claude/install-resources.sh /opt/dotfiles/tools/claude/install-resources.sh
COPY --chown=cosmdandy:cosmdandy tools/pi/statusline /opt/dotfiles/tools/pi/statusline
COPY --chown=cosmdandy:cosmdandy tools/pi/patches/*.patch /opt/dotfiles/tools/pi/patches/
COPY --chown=cosmdandy:cosmdandy tools/pi/knowledge/analytics.patch /opt/dotfiles/tools/pi/knowledge/
COPY --chown=cosmdandy:cosmdandy tools/pi/subagents/package.json tools/pi/subagents/package-lock.json tools/pi/subagents/batch-fingerprints.mjs tools/pi/subagents/execute-capacity.mjs tools/pi/subagents/fleet-roster.mjs /opt/dotfiles/tools/pi/subagents/
COPY --chown=cosmdandy:cosmdandy tools/pi/install-mcp.sh tools/pi/install-subagents-settings.sh tools/pi/settings.json tools/pi/mcp.json /opt/dotfiles/tools/pi/

# Home Manager links init.lua through ~/dotfiles; a dangling link silently skips plugin
# and Mason installs. Each build stage temporarily points ~/dotfiles at /opt/dotfiles,
# then removes the link before the final checkout is copied in.
COPY --chown=cosmdandy:cosmdandy tools/nvim /opt/dotfiles/tools/nvim

# Copy the zsh config so the core build can warm zinit plugins with ZSH_NO_DEFER=1.
COPY --chown=cosmdandy:cosmdandy tools/zsh /opt/dotfiles/tools/zsh

# NOTE: github's host keys must be in the system known_hosts. Provisioning runs
# from a lifecycle hook, which has no tty, so the default `StrictHostKeyChecking
# ask` cannot ask and git over ssh dies with "Host key verification failed" —
# the forwarded agent is there, only the host key was missing.
USER root
RUN ssh-keyscan -t rsa,ecdsa,ed25519 github.com >> /etc/ssh/ssh_known_hosts \
  && chmod 644 /etc/ssh/ssh_known_hosts
USER cosmdandy

# The wrapper lives outside the checkout so updating the clone cannot rewrite a running script.
COPY --chown=root:root container/dotfiles-provision /usr/local/bin/dotfiles-provision

# Fetch the exact public revision, never a moving main and never the builder's
# .git directory. The core and devops build layers do not depend on this stage.
FROM base AS checkout
ARG REVISION
RUN test -n "$REVISION" \
  && git init -q -b main "$HOME/dotfiles" \
  && cd "$HOME/dotfiles" \
  && git remote add origin https://github.com/CosmDandy/dotfiles.git \
  && git fetch -q --depth=1 origin "$REVISION" \
  && test "$(git rev-parse FETCH_HEAD)" = "$REVISION" \
  && git reset -q --hard FETCH_HEAD \
  && git update-ref refs/remotes/origin/main HEAD \
  && git branch --set-upstream-to=origin/main main \
  && git remote set-url origin git@github.com:CosmDandy/dotfiles.git \
  && container/image-key > "$HOME/.dotfiles-generation"

FROM base AS core-env
# NOTE: the profile marker is written BEFORE the switch — the activation's mason
# step runs nvim, and lsp.lua reads the marker to decide whether the IaC tools
# belong in this profile. Written after, core saw no marker and baked them in,
# and devops saw "core" and installed none of its own.
RUN echo core > "$HOME/.dotfiles-profile" \
  && ln -sfn /opt/dotfiles "$HOME/dotfiles" \
  && nix run --inputs-from /opt/dotfiles/nix home-manager -- \
      switch --flake "path:/opt/dotfiles?dir=nix#cosmdandy-core-$(uname -m)-linux" -b hm-backup \
  # zinit plugins: core only, devops inherits them with the layer. `|| true`
  # because the shell may exit non-zero over trivia like a missing TERM, long
  # after the clone.
  # NOTE: ZSH_NO_DEFER is what makes this work at all now. .zshrc defers zinit
  # (and atuin, and direnv) onto a `zle -F` handler that fires when the line
  # editor first goes idle — which never happens in `zsh -i -c exit`, so the
  # queue was carried out of the build unrun and every container cloned the
  # plugins again on its first prompt. Measured: 5 commands left in the queue
  # without it, 0 with it.
  && (ZSH_NO_DEFER=1 zsh -i -c exit >/dev/null 2>&1 || true) \
  && bash /opt/dotfiles/tools/claude/install-resources.sh --verify \
  && rm -f "$HOME/dotfiles" \
  # NOTE: mason build caches (npm ~71 MB, go ~66 MB, pip ~121 MB) must be
  # cleaned in the SAME RUN or they stay under a whiteout. pip caches the venv
  # wheels and is the largest.
  && rm -rf "$HOME/.npm" "$HOME/.cache/go-build" "$HOME/go/pkg/mod/cache" \
            "$HOME/.cache/pip" "$HOME/.cache/uv" \
  && nix-collect-garbage -d

# --- devops: core + IaC/K8s/container ---
FROM core-env AS devops-env
RUN echo devops > "$HOME/.dotfiles-profile" \
  && ln -sfn /opt/dotfiles "$HOME/dotfiles" \
  && nix run --inputs-from /opt/dotfiles/nix home-manager -- \
      switch --flake "path:/opt/dotfiles?dir=nix#cosmdandy-devops-$(uname -m)-linux" -b hm-backup \
  # NOTE: the warm-up repeats here for a different reason than in core —
  # completions are generated by .zshrc on first shell start, and devops brings
  # kubectl, helm, talosctl and k9s, which core did not have. It MUST come after
  # the switch: before it those binaries do not exist yet.
  && (zsh -i -c exit >/dev/null 2>&1 || true) \
  && rm -f "$HOME/dotfiles" \
  && rm -rf "$HOME/.npm" "$HOME/.cache/go-build" "$HOME/go/pkg/mod/cache" \
            "$HOME/.cache/pip" \
  && nix-collect-garbage -d

FROM core-env AS core
ARG REVISION
LABEL org.opencontainers.image.revision=$REVISION
COPY --from=checkout --chown=cosmdandy:cosmdandy /home/cosmdandy/dotfiles /home/cosmdandy/dotfiles
COPY --from=checkout --chown=cosmdandy:cosmdandy /home/cosmdandy/.dotfiles-generation /home/cosmdandy/.dotfiles-generation
RUN cd "$HOME/dotfiles" \
  && test "$(git rev-parse HEAD)" = "$REVISION" \
  && bash tools/claude/install-resources.sh --verify \
  && test "$(container/image-key)" = "$(cat "$HOME/.dotfiles-generation")" \
  && test "$(cat "$HOME/.dotfiles-profile")" = core \
  && nvim -l container/tests/nvim-completion.lua \
  && install -d -m 0700 "$HOME/.pi/agent/sessions" \
  && test -r "$HOME/.pi/agent/AGENTS.md" && "$HOME/.local/bin/pi" --version

FROM devops-env AS devops
ARG REVISION
LABEL org.opencontainers.image.revision=$REVISION
COPY --from=checkout --chown=cosmdandy:cosmdandy /home/cosmdandy/dotfiles /home/cosmdandy/dotfiles
COPY --from=checkout --chown=cosmdandy:cosmdandy /home/cosmdandy/.dotfiles-generation /home/cosmdandy/.dotfiles-generation
RUN cd "$HOME/dotfiles" \
  && test "$(git rev-parse HEAD)" = "$REVISION" \
  && bash tools/claude/install-resources.sh --verify \
  && test "$(container/image-key)" = "$(cat "$HOME/.dotfiles-generation")" \
  && test "$(cat "$HOME/.dotfiles-profile")" = devops \
  && nvim -l container/tests/nvim-completion.lua \
  && install -d -m 0700 "$HOME/.pi/agent/sessions" \
  && test -r "$HOME/.pi/agent/AGENTS.md" && "$HOME/.local/bin/pi" --version
