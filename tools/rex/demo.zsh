emulate -L zsh
[[ -t 1 && -t 2 && $TERM != dumb ]] || { print -u2 'Open this demo in a terminal.'; exit 1; }
export DOTFILES_DIR=${0:A:h:h:h}
source "$DOTFILES_DIR/tools/zsh/conf.d/activity.zsh" || exit 1
zmodload zsh/datetime

trap 'printf "\033]7501;id=command:state=clear\007\033[0m\033[?25h"' EXIT
trap 'exit 130' INT TERM HUP

report() {
    local msg=$(printf %s "$3" | base64 | tr -d '\n')
    printf '\033]7501;id=command:app=%s:state=%s:msg=%s%s\007' "$1" "$2" "$msg" "$4"
}

step() {
    local -F start=$EPOCHREALTIME
    local -a frames=(⠋ ⠙ ⠸ ⠴ ⠦ ⠇)
    local -i i=0
    while (( EPOCHREALTIME - start < $2 )); do
        printf '\r\033[K  \033[36m%s\033[0m %s  \033[2m%.1fs\033[0m' "${frames[i%6+1]}" "$1" "$((EPOCHREALTIME-start))"
        (( ++i ))
        sleep 0.1
    done
    printf '\r\033[K  %b %s\n' "${3:-\033[32m✓\033[0m}" "$1"
}

section() {
    printf '\n\033[1m%s\033[0m  \033[2m%s\033[0m\n' "$1" "$2"
}

ansible-playbook() {
    local -a modules=(setup package template service)
    local -i i
    for i in {1..4}; do
        report ansible working "Play 1 · Task $i/4 · $modules[i]"
        step "Task $i/4 · $modules[i]" 1.5
    done
}

glab() {
    report glab working 'Building image' ':progress=65'
    step 'Pipeline #1842 failed' 3 '\033[31m✗\033[0m'
    return 1
}

nix() {
    step 'Build completed' 3
}

terraform() {
    step 'Plan has changes · exit 2' 3
    return 2
}

printf '\033[?25l\033[1;36mACTIVITY  /  OFFLINE DEMO\033[0m\n'
print 'Open Activity or switch tabs. Ctrl+C to stop.'
if [[ -n $1 ]]; then
    typeset -a scenes=(
        'pi|pi|Reviewing changes'
        'opencode|OpenCode|Indexing workspace'
        'terraform|Terraform|Planning changes'
        'nix|Nix|Building closure'
        'nomad|Nomad|Scheduling jobs'
        'ansible|Ansible|Applying tasks'
        'sops|SOPS|Encrypting file'
        'docker|Docker|Building layers'
        'orb|OrbStack|Starting engine'
        'devpod|DevPod|Preparing workspace'
        'limactl|Lima|Booting machine'
        'tailscale|Tailscale|Checking peers'
        'curl|curl|Downloading data'
        'ssh|ssh|Connecting to dev-01'
        'scp|scp|Copying files'
        'rsync|rsync|Synchronizing files'
        'git|Git|Fetching objects'
        'gh|GitHub|Checking workflow'
        'glab|GitLab|Running pipeline'
        'nvim|nvim|Indexing symbols'
        'go|Go|Running tests'
        'python|Python|Running tests'
        'node|Node.js|Bundling modules'
        'brew|Homebrew|Installing formula'
        'uv|uv|Resolving packages'
        'psql|PostgreSQL|Running query'
        'sqlite3|SQLite|Indexing rows'
        'btop|btop|Sampling CPU'
        'top|top|Sampling processes'
        'zsh|zsh|Loading environment'
        'bash|bash|Running script'
        'yazi|Yazi|Loading previews'
        'bat|bat|Highlighting source'
        'tmux|tmux|Restoring panes'
        'atuin|Atuin|Searching history'
        'fzf|fzf|Filtering candidates'
        'jq|jq|Formatting JSON'
        'direnv|direnv|Loading environment'
    )
    typeset -i index=0 shown=0
    for scene in "${scenes[@]}"; do
        (( ++index ))
        IFS='|' read -r app name task <<< "$scene"
        [[ $1 == all || $1 == "$app" ]] || continue
        (( ++shown ))
        section "$index/$#scenes   $name" 'simulated activity'
        report "$app" working "$task"
        step "$task" 3.2 '\033[32mDone\033[0m'
    done
    (( shown )) || { print -u2 'Unknown demo. Use all or a command name.'; exit 2; }
    exit 0
fi
section '1/6   Pi' 'simulated events'
report pi working 'Reviewing changes'
step 'Reviewing changes' 3
report pi blocked 'Waiting for an answer' ':kind=question'
step 'Waiting for an answer · automatic in 4s' 4 '\033[33m?\033[0m'
report pi done 'Review complete'
step 'Review complete' 2
section '2/6   Ansible' 'simulated tasks · real activity wrapper'
activity ansible-playbook
sleep 2
section '3/6   GitLab' 'simulated failure · real activity wrapper'
activity glab ci status --wait
sleep 3
section '4/6   Nix' 'simulated build · real activity wrapper'
activity nix build
sleep 1
section '5/6   Terraform' 'simulated plan · real exit code handling'
activity terraform plan -detailed-exitcode
sleep 1
section '6/6   Shell' 'real commands · switch tabs now to test unread'
activity step 'Short command · no extra mark' 2
activity step 'Long command · background mark after completion' 11
print '\nDone. No external services contacted.'
sleep 3
