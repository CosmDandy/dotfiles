_starship_in_container() {
    [[ "$OSTYPE" == linux* ]] || return 1
    [[ -e /run/.containerenv || -e /.dockerenv || -e /run/host/container-manager || -d /opt/orbstack-guest ]] && return 0
    if [[ -r /run/systemd/container ]]; then
        local c; read -r c < /run/systemd/container
        [[ "$c" != wsl ]] && return 0
    fi
    return 1
}

# the machine type cannot change within a session, so it is computed once at load
if _starship_in_container; then
    # a container started from a VM shell (distrobox, toolbox) inherits the
    # environment — the VM badge must not come along with it
    unset STARSHIP_VM
elif command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt -q -v \
    && ! systemd-detect-virt -q -c; then
    # starship's env_var.STARSHIP_VM badge reads this instead of forking
    # systemd-detect-virt on every prompt (tools/starship/starship.toml).
    export STARSHIP_VM=1
fi
