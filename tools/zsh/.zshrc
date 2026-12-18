source "${${(%):-%x}:A:h}/cache-permissions.zsh" || return 1

# Terminal compatibility

# NOTE: Cache both terminfo outcomes per `TERM`; probe instead of assuming remote hosts know
# `xterm-ghostty`.
() {
    local dir=${XDG_CACHE_HOME:-$HOME/.cache}/zsh
    local ok=$dir/term-ok-$TERM bad=$dir/term-bad-$TERM
    [[ -f $ok ]] && return
    [[ -f $bad ]] && { export TERM='xterm-256color'; return }
    if infocmp "$TERM" &> /dev/null; then
        _zsh_cache_write "$ok" : 2> /dev/null
    else
        _zsh_cache_write "$bad" : 2> /dev/null
        export TERM='xterm-256color'
    fi
}

# Deferred startup
#
# Everything that is not needed to draw the FIRST prompt runs after it is on
# screen. The mechanism is a pipe watched by zle: `zle -F` calls its handler
# only when the line editor is idle, which by definition is after the prompt has
# been drawn. A precmd hook cannot do this — precmd runs BEFORE the prompt, so
# work moved there delays exactly what it was meant to speed up.
typeset -ga _deferred
typeset -gi _defer_redraw=0 _starship_known=0
_defer_builtin() { _deferred+=("${(j: :)@}") }
defer() { _defer_redraw=1; _defer_builtin "$@" }
_defer_run() {
    emulate -L zsh
    zle -F $1 2>/dev/null          # unregister first: this must never run twice
    # NOTE: the braces matter. A bare `exec ... 2>/dev/null` applies the
    # redirection to the SHELL itself, permanently — every later error in the
    # interactive session goes to /dev/null. The group keeps it to this line.
    { exec {1}>&- } 2>/dev/null
    local cmd _left=$PROMPT _right=$RPROMPT _width=$COLUMNS
    for cmd in $_deferred; do
        eval $cmd
    done
    _deferred=()
    if (( _defer_redraw || ! _starship_known )) ||
       [[ $_left != "$PROMPT" || $_right != "$RPROMPT" || $_width != $COLUMNS ]]; then
        zle reset-prompt 2>/dev/null
    fi
}
_defer_arm() {
    emulate -L zsh
    (( $#_deferred )) || return 0
    # Escape hatch, and the way the deferral is A/B tested: run the queue right
    # here and the shell behaves as it did before any of this existed.
    if [[ -n $ZSH_NO_DEFER ]]; then
        local cmd
        for cmd in $_deferred; do eval $cmd; done
        _deferred=()
        return 0
    fi
    local fd
    exec {fd}< <(:)                # readable immediately, so zle fires at once
    zle -F $fd _defer_run
}

# NOTE: defined FIRST, before anything can queue work. `defer _compinit_run`
# sits two hundred lines above where this block used to live, and zsh reported
# exactly that: "command not found: defer".

# External environment

# NOTE: Resolve the checkout path for macOS and Linux.
export DOTFILES_DIR="${HOME}/.dotfiles"
[[ ! -d "$DOTFILES_DIR" ]] && export DOTFILES_DIR="${HOME}/dotfiles"

# NOTE: Prefer the workspace `work.env` over the checkout `.env`; export only the allowlist so
# new entries are not inherited by default.
() {
    local f
    for f in "$HOME/.config/dp/work.env" "$DOTFILES_DIR/.env"; do
        [[ -r $f ]] && { typeset -g _DP_ENV_FILE=$f; return }
    done
}
if [[ -n $_DP_ENV_FILE ]]; then
    source "$_DP_ENV_FILE"
    () {
        # NOTE: Leave `GITLAB_TOKEN` unexported so it cannot override glab's configured token.
        local -a keep=(JIRA_URL JIRA_USERNAME JIRA_API_TOKEN TIMING_MCP_URL)
        local -a found=()
        local line v
        # Parsed by hand rather than with sed: BSD and GNU differ in BRE.
        while IFS= read -r line || [[ -n $line ]]; do
            [[ $line =~ '^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=' ]] \
                && found+=("$match[2]")
        done < "$_DP_ENV_FILE"
        for v in $found; do
            (( ${keep[(Ie)$v]} )) || typeset +x "$v" 2> /dev/null
        done
        for v in $keep; do
            [[ -n ${(P)v} ]] && export "$v"
        done
    }
fi

if [[ -r "$HOME/.atuin/bin/env" ]]; then
    source "$HOME/.atuin/bin/env"
fi

# SSH agent forwarding across a tmux reattach

# NOTE: Create `~/.ssh` first; system known_hosts does not require a user directory.
if [[ -n "$SSH_AUTH_SOCK" && "$SSH_AUTH_SOCK" != "$HOME/.ssh/ssh_auth_sock" ]]; then
    mkdir -p -m 700 "$HOME/.ssh"
    ln -sf "$SSH_AUTH_SOCK" "$HOME/.ssh/ssh_auth_sock"
fi
# NOTE: Export the stable path only if it resolves to a socket.
[[ -S "$HOME/.ssh/ssh_auth_sock" ]] && export SSH_AUTH_SOCK="$HOME/.ssh/ssh_auth_sock"

# zsh options

set -o vi
# Backspace may cross the point where insert mode was entered.
bindkey -M viins '^?' backward-delete-char
bindkey -M viins '^H' backward-delete-char
KEYTIMEOUT=1 # default 40 = 0.4s of lag on every Esc

# Cursor shape as the mode indicator: block for normal, bar for insert.
_cursor_shape() { case $KEYMAP in vicmd) print -n '\e[2 q';; *) print -n '\e[6 q';; esac }
zle -N zle-keymap-select _cursor_shape
zle -N zle-line-init     _cursor_shape

HISTFILE=~/.zsh_history
HISTSIZE=100000
SAVEHIST=100000

setopt EXTENDED_HISTORY     # timestamps cannot be reconstructed afterwards
setopt HIST_IGNORE_SPACE
setopt HIST_IGNORE_DUPS
setopt HIST_IGNORE_ALL_DUPS
setopt HIST_SAVE_NO_DUPS
setopt HIST_FIND_NO_DUPS
setopt HIST_VERIFY          # show !! and !$ in the line instead of running them
setopt SHARE_HISTORY
# NOTE: Use fcntl locking for shared history even when the system rc is skipped.
setopt HIST_FCNTL_LOCK

# Completion system

# NOTE: Deduplicate before `compinit` walks `fpath`.
typeset -U path fpath

# Cache only — no hand-written completions are kept in the repo any more.
fpath=("${XDG_CACHE_HOME:-$HOME/.cache}/zsh/completions" $fpath)

# NOTE: Add Nix and zinit completion directories before `compinit`, including on Linux.
() {
    local d
    for d in "$HOME/.nix-profile/share/zsh/site-functions" \
             "$HOME/.nix-profile/share/zsh/vendor-completions" \
             "${XDG_DATA_HOME:-$HOME/.local/share}/zinit/completions"; do
        [[ -d $d ]] && fpath=("$d" $fpath)
    done
}

# Invalidate the dump when CLI completion files are added; `-C` would reuse it.
typeset -g _comp_fresh=0
() {
    local cdir="${XDG_CACHE_HOME:-$HOME/.cache}/zsh/completions"
    local -a before=("$cdir"/_*(N))
    local tool
    for tool in kubectl helm talosctl k9s devpod docker; do
        (($+commands[$tool])) && [[ ! -f "$cdir/_$tool" ]] && _zsh_cache_write "$cdir/_$tool" "$tool" completion zsh 2> /dev/null
    done
    # cobra CLIs need -s
    for tool in gh glab; do
        (($+commands[$tool])) && [[ ! -f "$cdir/_$tool" ]] && _zsh_cache_write "$cdir/_$tool" "$tool" completion -s zsh 2> /dev/null
    done
    # atuin has its own syntax
    (($+commands[atuin])) && [[ ! -f "$cdir/_atuin" ]] && _zsh_cache_write "$cdir/_atuin" atuin gen-completions --shell zsh 2> /dev/null
    # clap style
    for tool in uv uvx; do
        (($+commands[$tool])) && [[ ! -f "$cdir/_$tool" ]] && _zsh_cache_write "$cdir/_$tool" "$tool" --generate-shell-completion zsh 2> /dev/null
    done
    local -a after=("$cdir"/_*(N))
    (( $#after != $#before )) && _comp_fresh=1
}

autoload -Uz compinit
_compdump_identity() {
    local -A info
    zmodload -F zsh/stat b:zstat || return 1
    zstat -L -H info -F '%s.%N' -r "$@" || return 1
    (( ${info[uid]%% *} == EUID && info[nlink] == 1 &&
       (${info[mode]%% *} & 8#170022) == 8#100000 )) || return 1
    REPLY="$info[device]:$info[inode]:$info[size]:$info[mtime]:$info[ctime]"
}
# NOTE: Queue `compinit` first, ahead of completion consumers. `(#q…)` requires `EXTENDED_GLOB`
# here.
_compinit_run() {
    setopt local_options extended_glob
    # NOTE: our OWN dump file. Debian's /etc/zsh/zshrc runs a global compinit
    # before ~/.zshrc and rewrites the shared ~/.zcompdump on every start, so
    # the age check never fired and `rm ~/.zcompdump` changed nothing.
    local dump="${ZDOTDIR:-$HOME}/.zcompdump-${ZSH_VERSION}"
    # NOTE: the glob is assigned to an array on purpose. Inside [[ ]] it expands
    # before the expression is parsed, and with zero matches `-n` is left
    # without an operand — the condition is then false ALWAYS, including when
    # the left side of || is true.
    local -a stale=($dump(#qN.mh+24))
    local mask=$(umask) REPLY before fd
    {
        umask 077
        if [[ -e $dump || -L $dump ]]; then
            _compdump_identity -- "$dump" || return 1
            if (( ! $#stale && ! _comp_fresh )); then
                compinit -C -d "$dump"
                return $?
            fi
            if (( $#stale )); then
                before=$REPLY
                zmodload -F zsh/system b:sysopen || return 1
                sysopen -r -o nofollow,nonblock -u fd "$dump" || return 1
            fi
        fi
        compinit -d "$dump" || return $?
        if [[ ${_comp_secure:-} == yes ]]; then
            _compdump_identity -- "$dump" || return 1
            [[ $REPLY == "$before" ]] || command rm -f -- "$dump"
        elif [[ -n $fd ]] && _compdump_identity -f "$fd" && [[ $REPLY == "$before" ]] &&
             _compdump_identity -- "$dump" && [[ $REPLY == "$before" ]]; then
            command touch -cm /dev/fd/$fd || true
        fi
    } always {
        [[ -z ${fd:-} ]] || exec {fd}<&-
        umask "$mask"
        unset _comp_fresh
    }
}
_defer_builtin _compinit_run

# Navigation

alias ..='cd ..'
alias ...='cd ../..'
alias ....='cd ../../..'
alias .....='cd ../../../..'
alias sz='source ~/.zshrc'

alias v='nvim'
alias b='btop'

alias c='clear'
alias e='exit'

alias ls='eza'
alias la='eza -laghm --all --icons --git --color=always'
alias lt='eza --tree --level=2 --icons'

alias grep='grep --color=auto'
alias diff='diff --color=auto'
alias less='less -R'
# NOTE: Programs that launch their own pager need `LESS`; a shell alias does not reach them.
export LESS='-R -F -X -i'
export LESSHISTFILE=/dev/null

# df and du are deliberately not aliased: hiding flags misleads when
# machine-readable output is needed.

alias psa='source .venv/bin/activate'

# git / GitHub / GitLab

alias gc='git clone'
alias gs='git status'
alias gp='git pull'
# NOTE: reset --hard discards uncommitted work — that is the point of the alias
# ("force from the cloud"), but check git status first.
alias dfu='(cd "$DOTFILES_DIR" && git fetch origin && git reset --hard @{u}) && echo "✓ Dotfiles updated" || echo "✗ Failed to update dotfiles"'

alias gha='gh run list'
alias ghaw='gh run watch'
alias ghav='gh run view'
alias ghar='gh run rerun'
alias gharf='gh run rerun --failed'

alias ghrv='gh repo view --web'

# Docker

alias dc='docker compose'
alias lzd='lazydocker'

# DevPod

# NOTE: DevPod forwards the caller's agent socket, not the `IdentityAgent` selected by OpenSSH;
# prefer the dedicated socket.
devpod() {
    local sock="$HOME/.local/state/ssh-agents/devpod.sock"
    if [[ -S "$sock" ]]; then
        SSH_AUTH_SOCK="$sock" command devpod "$@"
    else
        # NOTE: Warn on macOS before falling back to the main agent.
        if [[ "$OSTYPE" == darwin* ]]; then
            local label="org.nixos.ssh-devpod-agent"
            print -u2 "devpod: dedicated agent socket is down, container gets the main agent instead"
            print -u2 "  restart: launchctl bootout gui/\$UID/$label; launchctl bootstrap gui/\$UID ~/Library/LaunchAgents/$label.plist"
        fi
        command devpod "$@"
    fi
}

# Kubernetes

alias k='kubectl'
alias kgp='kubectl get pods'
alias kgs='kubectl get svc'
alias kl='kubectl logs -f'
alias kctx='kubectl config use-context'
alias kns='kubectl config set-context --current --namespace'

# tmux

alias t='tmux'
alias ta='tmux attach'
alias tl='tmux list-sessions'
alias tks='tmux kill-server'

tw() {
    local count="${1:-3}"
    local name="${2:-$(basename "$PWD")}"
    name="${name#.}"
    name="${name//./-}"
    tmux new-session -d -s "$name" -c "$PWD"
    for i in $(seq 2 "$count"); do
        tmux new-window -t "${name}:" -c "$PWD"
    done
    tmux select-window -t "${name}:1"
    if [[ -n "$TMUX" ]]; then
        tmux switch-client -t "$name"
    else
        tmux attach -t "$name"
    fi
}

t3() { tw 3 "$1"; }
t6() { tw 6 "$1"; }

tn() {
    local name="${1:-$(basename "$PWD")}"
    name="${name#.}"
    name="${name//./-}"
    "$DOTFILES_DIR/tools/devpod/tmux-enter.sh" "$name" "$PWD"
}

# Plugin manager

ZINIT_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}/zinit/zinit.git"

if [[ ! -d $ZINIT_HOME ]]; then
    mkdir -p "$(dirname $ZINIT_HOME)"
    git clone https://github.com/zdharma-continuum/zinit.git "$ZINIT_HOME"
fi

export ZSH_AUTOSUGGEST_HIGHLIGHT_STYLE="fg=#586e75" # solarized base01

# NOTE: zinit itself is deferred, not just its plugins. The plugins already had
# `wait lucid`, so they loaded after the first prompt — but sourcing the manager
# that schedules them cost 33 ms BEFORE it. Now nothing of this touches the
# first prompt; `wait lucid` still applies once zinit is up.
_zinit_load() {
    if [[ ! -d $ZINIT_HOME ]]; then
        mkdir -p "$(dirname $ZINIT_HOME)"
        git clone https://github.com/zdharma-continuum/zinit.git "$ZINIT_HOME"
    fi
    source "${ZINIT_HOME}/zinit.zsh"

    # NOTE: no `wait lucid` any more. Turbo defers a plugin until the next
    # precmd — which made sense when zinit was sourced at file scope, but this
    # whole function already runs after the first prompt. Kept together the two
    # delays stack: the plugins then waited for the next precmd, i.e. until
    # after the first command was run, and a fresh shell had no autosuggestions
    # at all until you typed something. Reported as "new session does not
    # suggest, old one does".
    typeset -g ZSH_AUTOSUGGEST_MANUAL_REBIND=1
    source "$DOTFILES_DIR/tools/zsh/plugins.zsh"
}
_defer_builtin _zinit_load

# conf.d modules

# NOTE: one pass, and private/ must follow it — the private files override
# defaults that conf.d has to have set first. Function-to-function calls do not
# care about order. Platform files decide for themselves whether to load.
for f in "$DOTFILES_DIR/tools/zsh/conf.d/"*.zsh(N); do source "$f"; done

for f in "$DOTFILES_DIR/private/zsh/"*.sh(N-.); do
    _defer_redraw=1
    source "$f"
done

autoload -Uz _zinit
((${+_comps})) && _comps[zinit]=_zinit

# External tool integrations

_starship_trim() {
    local bin=$commands[starship] script suffix digest
    [[ $bin == /* && $bin != *[^a-zA-Z0-9._/+:-]* ]] || return 0
    IFS= read -r -d '' script < "$1" && return 0
    suffix=$'\nPROMPT2="$('"$bin"$' prompt --continuation)"\n'
    [[ $script == *"$suffix" && $script != *@starship@* ]] || return 0
    digest=$(print -rn -- "${script//$bin/@starship@}" | openssl dgst -sha256) || return 0
    local starship_1_28_sha256=69ec06accb7ffd63ed93b0ab26314fedfce4a6164597c3d9a86d7770eef166fc
    [[ ${digest##* } == $starship_1_28_sha256 ]] || return 0
    _zsh_cache_write "$1" print -r -- "${script%"$suffix"}" || return 1
    _starship_known=1
}

# Cache generated init scripts; Atuin and Starship assign their session IDs when sourced, not
# when generated.
_init_cached() {
    emulate -L zsh
    # NOTE: Disable `LOCAL_OPTIONS` so init options such as Starship's `PROMPT_SUBST` survive
    # this helper.
    unsetopt local_options
    local tool=$1; shift
    (( $+commands[$tool] )) || return 0
    local file="${XDG_CACHE_HOME:-$HOME/.cache}/zsh/init-${tool}.zsh"
    # NOTE: Key the cache by resolved executable path, not mtime: Nix paths change and cached
    # hooks can point into a collected store path.
    local real=${commands[$tool]:A} stamp="$file.src" prev=
    [[ -r $stamp ]] && prev=$(<$stamp)
    if [[ $tool == starship ]]; then
        real+=:prompt-v1
        _starship_known=0
        if [[ -s $file && $prev == "${real}:trimmed" ]]; then
            _starship_known=1
            prev=$real
        fi
    fi
    if [[ ! -s $file || $prev != $real ]]; then
        if _zsh_cache_write "$file.new" "$@" 2>/dev/null &&
           { [[ $tool != starship ]] || _starship_trim "$file.new" 2>/dev/null } &&
           mv -f "$file.new" "$file"; then
            [[ $tool == starship && $_starship_known == 1 ]] && real+=:trimmed
            _zsh_cache_write "$stamp" print -r -- "$real"
        else
            [[ $tool == starship ]] && _starship_known=0
            rm -f "$file.new"
            eval "$("$@")"      # cache unusable: fall back to the old way
            return 0
        fi
    fi
    source "$file"
}

_init_cached starship starship init zsh

# Prompt behaviour on top of starship

# NOTE: Skip system Git config only for Starship's prompt; normal Git still needs it.
PROMPT=${PROMPT//'$('/'$(GIT_CONFIG_NOSYSTEM=1 '}
RPROMPT=

# Starship replaces the continuation prompt with a bare `∙`, which hides what
# zsh is waiting for. %_ names it (dquote, for, cmdsubst); the right side says
# how to get out.
PROMPT2='%F{yellow}%_>%f '
RPROMPT2='%F{8}^C cancel%f'

# Transient prompt: once a line is accepted its prompt collapses to the bare
# arrow, so the scrollback reads as a list of commands. precmd puts the full
# prompt back before the next one is drawn.
#
# Both prompts open with OSC 133;A, the mark tmux copy-mode jumps between with
# [ and ]. Ghostty's own shell integration emits it only for shells it launched
# itself, never inside a tmux pane or over devpod ssh.
# NOTE: the mark must live inside PROMPT, not be printed from precmd: the
# collapse redraws the line, and tmux drops the mark of a line that is erased.
typeset -g _prompt_mark=$'%{\e]133;A\e\\%}'
typeset -g _full_prompt=$_prompt_mark$PROMPT _full_rprompt=$RPROMPT
_prompt_collapse() {
    local c=green
    (( ${STARSHIP_CMD_STATUS:-0} )) && c=red
    PROMPT="$_prompt_mark%F{$c}❯%f " RPROMPT=
    zle .reset-prompt
}
_prompt_restore() { PROMPT=$_full_prompt RPROMPT=$_full_rprompt }
autoload -Uz add-zle-hook-widget add-zsh-hook
add-zle-hook-widget line-finish _prompt_collapse
add-zsh-hook precmd _prompt_restore

# Pickers supply their own rows. Do not initialize fzf widgets: Atuin owns history search.
if (($+commands[fzf])); then
    (($+commands[fd])) && export FZF_DEFAULT_COMMAND='fd --type f --hidden --follow --exclude .git'
    # Apply the preset first: it resets border and info options. A row-based ceiling keeps
    # short lists compact; horizontal borders avoid the asymmetric side gutter.
    # Theme switches rebuild options from this base rather than stacking color overrides.
    typeset -g _FZF_BASE_OPTS='--height=~15 --layout=reverse --style=minimal --border=horizontal --header-border=bottom --color=base16,gutter:-1 --gutter=" " --info=inline-right --prompt="❯ " --pointer="▸" --marker="✓"'

    # Use an override or OS setting at startup; OSC 11 reads the tty and can consume typeahead.
    _term_bg_is_dark() {
        emulate -L zsh
        # An explicit override takes precedence, including in containers.
        [[ -n $DP_TERM_BG ]] && { [[ $DP_TERM_BG == dark ]]; return }
        # NOTE: Cache the macOS appearance lookup; `term-theme` updates the cache.
        local cache=${XDG_CACHE_HOME:-$HOME/.cache}/zsh/term-bg
        local -a fresh=($cache(Nms-300))
        if (( $#fresh )); then
            [[ $(<$cache) == dark ]]
            return
        fi
        [[ $OSTYPE == darwin* ]] && {
            local bg=light
            [[ $(defaults read -g AppleInterfaceStyle 2>/dev/null) == Dark ]] && bg=dark
            _zsh_cache_write "$cache" print -r -- "$bg" 2>/dev/null
            [[ $bg == dark ]]
            return
        }
        return 0    # container, nobody said otherwise: dark
    }

    # Probe the terminal only on explicit request, outside startup and picker pipelines.
    _term_bg_probe() {
        emulate -L zsh
        local old reply
        # NOTE: Open `/dev/tty` to check for a controlling terminal; the group catches zsh's
        # redirection error.
        { old=$(stty -g < /dev/tty) } 2>/dev/null || return 2
        {
            stty raw -echo < /dev/tty
            print -n '\e]11;?\e\\' > /dev/tty
            # NOTE: Stop at the OSC ST terminator instead of waiting for timeout.
            IFS= read -r -s -t 0.2 -d '\' reply < /dev/tty
            # NOTE: Retry/drain a late OSC reply so it cannot become the next program's input.
            [[ $reply == *rgb:* ]] || IFS= read -r -s -t 0.3 -d '\' reply < /dev/tty
            if [[ $reply != *rgb:* ]]; then
                local junk
                while IFS= read -r -s -t 0.02 -k 1 junk < /dev/tty; do :; done
            fi
        } always {
            # Restore tty settings even if the read is interrupted.
            stty "$old" < /dev/tty
        }
        [[ $reply == *rgb:* ]] || return 2
        local -a ch
        ch=(${(s:/:)${reply#*rgb:}})
        (( $#ch == 3 )) || return 2
        # rgb:RRRR/GGGG/BBBB — 16 bits per channel, the high byte decides
        local hex=${ch[1]:0:2}${ch[2]:0:2}${ch[3]:0:2}
        # NOTE: Use plain globs: `emulate -L zsh` does not enable `EXTENDED_GLOB`.
        [[ $hex == ?????? && $hex != *[^0-9a-fA-F]* ]] || return 2
        local -i r=16#${hex:0:2} g=16#${hex:2:2} b=16#${hex:4:2}
        (( (r * 299 + g * 587 + b * 114) / 1000 < 128 ))
    }

    # Applied once at startup and again whenever `term-theme` is run. Per-fzf
    # -launch was the first design and it cost two defects: a late answer landed
    # in the next program's input, and holding the tty inside a pipeline stopped
    # whatever else was in it (`_dp_rows | fzf` died with "you have suspended
    # jobs"). Startup looked like the safe moment — it is not, it is the moment
    # typeahead exists. Hence: no terminal at startup at all.
    _fzf_theme_apply() {
        local theme rc
        _term_bg_is_dark; rc=$?
        if (( rc == 1 )); then
            # base2 over base3, the pair nvim uses for CursorLine in light mode
            # (colorscheme.lua: hl.CursorLine). The text keeps the normal
            # foreground exactly as it does there — the bar alone marks the
            # line, the pointer says which one. Matches in sol_blue, the theme's
            # own accent.
            theme='--color=border:#93a1a1,bg+:#eee8d5,fg+:#657b83,hl:#268bd2,hl+:#268bd2'
        else
            # dark: base02 over base03, the same pair on the other side, and the
            # values the indices resolved to before — this side already looked
            # right and is left alone.
            theme='--color=border:#335e69,bg+:#073642,fg+:#fdf6e3,hl+:#2aa198'
        fi
        # NOTE: rebuilt from the base, not appended to. `term-theme` calls this
        # again, and appending would stack a second --color onto the first.
        export FZF_DEFAULT_OPTS="$_FZF_BASE_OPTS $theme"
    }
    _fzf_theme_apply

    # Re-detect and repaint without restarting the shell. With no argument it
    # asks the terminal (the only source a container has); `term-theme light`
    # and `term-theme dark` set it outright.
    term-theme() {
        emulate -L zsh
        case $1 in
            light|dark) export DP_TERM_BG=$1 ;;
            '')  _term_bg_probe && export DP_TERM_BG=dark || export DP_TERM_BG=light ;;
            *)   print -u2 "term-theme: light | dark | (пусто — спросить терминал)"; return 1 ;;
        esac
        # NOTE: the cache is updated too, or every shell started in the next
        # five minutes would still read the old answer off disk.
        local cache=${XDG_CACHE_HOME:-$HOME/.cache}/zsh/term-bg
        _zsh_cache_write "$cache" print -r -- "$DP_TERM_BG" 2>/dev/null
        _fzf_theme_apply
        print -r -- "theme: $DP_TERM_BG"
    }
fi

# NOTE: Initialize Atuin before restoring its overwritten bindings; Ctrl-R is unavailable until
# deferred setup runs.
_atuin_setup() {
    _init_cached atuin atuin init zsh
    # '?' back to a plain character on an empty prompt
    bindkey -r '?' 2> /dev/null
    bindkey -M viins '?' self-insert 2> /dev/null
    # Use the stock `up-line-or-history` widget.
    bindkey -M vicmd 'k' up-line-or-history 2> /dev/null
    bindkey -M vicmd '/' vi-history-search-backward 2> /dev/null
    # The same keys in Graphite, in command mode only.
    bindkey -M vicmd 'т' up-line-or-history 2> /dev/null
    bindkey -M vicmd 'ъ' vi-history-search-backward 2> /dev/null
    # Install the widget override from `conf.d/atuin.zsh` after Atuin creates its widgets.
    _atuin_inline_height
}
_defer_builtin _atuin_setup

# NOTE: Deferred direnv first sees `.envrc` at the next prompt.
_defer_builtin _init_cached direnv direnv hook zsh

# Run Bash-style completion registration after `compinit`.
_bashcomp_init() {
    autoload -U +X bashcompinit && bashcompinit
    # dynamic path so it survives a nix update
    (($+commands[terraform])) && complete -o nospace -C "$(command -v terraform)" terraform

    # Cache argcomplete output to avoid spawning Python at each startup.
    if (($+commands[register-python-argcomplete])); then
        local af="${XDG_CACHE_HOME:-$HOME/.cache}/zsh/completions/ansible-argcomplete.zsh"
        if [[ ! -f "$af" ]]; then
            (
                umask 077
                local acmd
                for acmd in ansible ansible-playbook ansible-vault ansible-galaxy ansible-config ansible-doc ansible-inventory; do
                    (($+commands[$acmd])) && register-python-argcomplete "$acmd"
                done > "$af" 2> /dev/null
            )
        fi
        [[ -s "$af" ]] && source "$af"
    fi
}
_defer_builtin _bashcomp_init
_defer_builtin '(( $+functions[_zsh_autosuggest_start] )) && _zsh_autosuggest_start'

# Everything queued with `defer` runs from here, once the first prompt is on
# screen. Last line of the file on purpose: whatever is queued after this point
# would never be armed.
_defer_arm
