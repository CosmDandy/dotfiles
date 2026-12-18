# Forward a zone-specific age key, never the personal key, to shared DevPod hosts. Private
# config supplies the vault entry name.
alias dpd='devpod delete'

# Every call this tool makes, with what it cost. The point is not debugging a
# single run — it is having enough runs to answer "what timeout is right here",
# which no single observation can.
#
# TSV, five columns: when, what, how long in ms, how it went, then free
# key=value pairs. Appended one short line at a time, so several shells and the
# detached job runner can all write to it without a lock: writes under the pipe
# buffer are atomic with O_APPEND.
: ${DP_LOG:=${XDG_STATE_HOME:-$HOME/.local/state}/dp/events.tsv}
# Export the log path so detached jobs use the same file.
typeset -gx DP_LOG
: ${DP_LOG_MAX_KB:=2048}

# Persist `ds` landing mode: shell, tmux, or tmux then exit on successful detach.
: ${DP_TMUX_FLAG:=${XDG_STATE_HOME:-$HOME/.local/state}/dp/tmux-mode}

_dp_tmux_mode() {
  emulate -L zsh
  local m=off
  [[ -r $DP_TMUX_FLAG ]] && m=$(< $DP_TMUX_FLAG)
  case $m in on|exit) print -r -- $m ;; *) print -r -- off ;; esac
}

_dp_tmux_set() {
  emulate -L zsh
  local dir=${DP_TMUX_FLAG:h}
  [[ -d $dir ]] || mkdir -p -- $dir 2>/dev/null || return 1
  print -r -- "$1" > $DP_TMUX_FLAG
}

_dp_tmux_cycle() {
  emulate -L zsh
  case $(_dp_tmux_mode) in
    off) _dp_tmux_set on ;;
    on)  _dp_tmux_set exit ;;
    *)   _dp_tmux_set off ;;
  esac
}

zmodload zsh/datetime 2>/dev/null

# NOTE: Keep the normal logging path fork-free.
_dp_log() {
  emulate -L zsh
  [[ -n $DP_LOG ]] || return 0
  # NOTE: `status` is read-only in zsh.
  local event=$1 ms=$2 st=$3
  shift 3
  local dir=${DP_LOG:h}
  [[ -d $dir ]] || mkdir -p -- $dir 2>/dev/null || return 0
  # NOTE: Use `strftime` and `printf` to produce the timestamp and real TSV separators.
  local ts
  strftime -s ts '%Y-%m-%dT%H:%M:%S' $EPOCHSECONDS
  printf '%s\t%s\t%s\t%s\t%s\n' "$ts" "$event" "$ms" "$st" "${(j: :)@}" >> $DP_LOG
}

_dp_log_roll() {
  emulate -L zsh
  [[ -n $DP_LOG ]] || return 0
  local -a big=( $DP_LOG(N.Lk+$DP_LOG_MAX_KB) )
  (( $#big )) && mv -f -- $DP_LOG $DP_LOG.1 2>/dev/null
  return 0
}

# Check the existing mux socket without starting SSH.
_dp_master_state() {
  emulate -L zsh
  local -a sock=( $HOME/.ssh/sockets/*@${1}.devpod:22(N=) )
  (( $#sock )) && print -r -- up || print -r -- down
}

# Classify SSH 255 by stderr; `UNKNOWN port 65535` can be a ProxyCommand failure.
_dp_drop_reason() {
  emulate -L zsh
  case $1 in
    *'Timeout, server'*'not responding'*)  print timeout ;;
    *'Broken pipe'*|*'Connection reset'*)   print broken-pipe ;;
    *'closed by UNKNOWN port 65535'*)       print proxy-closed ;;
    *'closed by remote host'*)              print remote-closed ;;
    *'Killed by signal'*)                   print killed ;;
    *'Permission denied'*)                  print auth ;;
    # NOTE: Match `.devpod` resolution failures before generic DNS errors: the generated entry
    # may be missing.
    *'Could not resolve hostname'*'.devpod'*) print no-ssh-entry ;;
    *'timed out'*|*'No route to host'*|*'Network is unreachable'*|*'Connection refused'*|*'resolve'*)
                                            print connect-failed ;;
    # NOTE: A mux client can exit 255 silently; inspect logs for the detached master.
    '')                                     print master-lost ;;
    *)                                      print other ;;
  esac
}

# Use elapsed time to distinguish ambiguous setup failures from later drops; omit manual
# reconnect advice if an automatic retry follows.
_dp_drop_verdict() {
  emulate -L zsh
  local id=$1 reason=$3 last=$4 auto=$5
  local -i ms=$2
  local took=$(_dp_dur $(( ms / 1000 )))
  case $reason in
    killed) return 0 ;;
    timeout|broken-pipe|proxy-closed|remote-closed|connect-failed|master-lost)
      if (( ms >= 20000 )) && [[ $reason != connect-failed ]]; then
        local what='network lost'
        [[ $reason == remote-closed ]] && what='closed by the container side'
        [[ $reason == proxy-closed ]] && what='devpod tunnel died'
        [[ $reason == master-lost ]] && what='shared ssh connection died'
        print -u2 -P "%F{yellow}ds: $id — connection dropped after $took ($what).%f"
        [[ -n $auto ]] \
          && print -u2 "    tmux keeps running there; reconnecting once it answers again." \
          || print -u2 "    tmux keeps running there; \`ds $id\` reattaches."
        return 0
      fi
      if [[ -n $auto ]]; then
        print -u2 -P "%F{yellow}ds: $id — still not answering ($reason), waiting again.%f"
        return 0
      fi ;;
  esac
  print -u2 -P "%F{red}ds: $id — could not get in ($reason after $took).%f"
  [[ -n $last ]] && print -u2 -r -- "    $last"
  return 0
}

_dp_dur() {
  emulate -L zsh
  local -i s=$1
  if (( s >= 3600 )); then print -r -- "$(( s / 3600 ))h$(( s % 3600 / 60 ))m"
  elif (( s >= 60 )); then print -r -- "$(( s / 60 ))m$(( s % 60 ))s"
  else print -r -- "${s}s"; fi
}

# Start the existing container by workspace UID (`dev.containers.id`); avoid the ProxyCommand's
# image check on stopped workspaces.
_dp_start_container() {
  emulate -L zsh
  local id=$1 host uid t0=$EPOCHREALTIME
  local -i ms rc
  local -a c=( ${(ps:\t:)"$(awk -F'\t' -v i="$id" '$1==i{print $4"\t"$5; exit}' $DP_SNAPSHOT 2>/dev/null)"} )
  host=$c[1] uid=$c[2]
  [[ -n $uid && $uid != - ]] || return 1
  local cmd="c=\$(docker ps -aq --filter label=dev.containers.id=$uid); [ -n \"\$c\" ] && docker start \$c >/dev/null"
  if [[ $host == - ]]; then
    sh -c "$cmd"
  else
    # NOTE: Reuse but do not create a master in this one-off call; `_dp_warm` should create the
    # logged master.
    ssh -o BatchMode=yes -o ConnectTimeout=5 -o ControlMaster=no -T "$host" "$cmd" 2>/dev/null
  fi
  rc=$?
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  _dp_log start $ms $(( rc == 0 ? 0 : 1 )) "id=$id" "rc=$rc"
  return $rc
}

# Warm provider and workspace masters with logfile output because failed mux clients may be
# silent.
_dp_warm() {
  emulate -L zsh
  local id=$1 master=$3 host dir=${DP_LOG:h}/ssh
  local -i patience=$2 ms rc
  [[ -d $dir ]] || mkdir -p -- $dir
  host=$(awk -F'\t' -v i="$id" '$1==i{print $4; exit}' $DP_SNAPSHOT 2>/dev/null)
  if [[ -n $host && $host != - ]] && ! ssh -O check "$host" >/dev/null 2>&1; then
    ssh -E $dir/$host.log -o LogLevel=INFO -o BatchMode=yes -o ConnectTimeout=5 \
      -T "$host" true 2>/dev/null
  fi
  local t0=$EPOCHREALTIME
  ssh -E $dir/$id.devpod.log -o LogLevel=INFO -o BatchMode=yes -o ConnectTimeout=$patience \
    -T "${id}.devpod" true 2>/dev/null
  rc=$?
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  _dp_log connect $ms $(( rc == 0 ? 0 : 1 )) "id=$id" path=fast "master=$master" "rc=$rc"
}

# Check the provider master first and ignore stale log entries.
_dp_master_cause() {
  emulate -L zsh
  local id=$1 dir=${DP_LOG:h}/ssh host f
  host=$(awk -F'\t' -v i="$id" '$1==i{print $4; exit}' $DP_SNAPSHOT 2>/dev/null)
  local -a fresh
  for f in $dir/$host.log $dir/$id.devpod.log; do
    fresh=( $f(N.ms-120) )
    (( $#fresh )) || continue
    f=$(tail -n 1 -- $f)
    [[ -n $f ]] && { print -r -- "${f//$'\r'/}"; return 0 }
  done
  return 1
}

# Test provider TCP independently of the old SSH master; retry only if a fresh probe still finds
# a running container, so reconnect does not undo a stop.
_dp_await_workspace() {
  emulate -L zsh
  setopt local_options local_traps
  local id=$1 reason=$2
  local t0=$EPOCHREALTIME host addr port st outcome
  local -i ms int=0
  host=$(awk -F'\t' -v i="$id" '$1==i{print $4; exit}' $DP_SNAPSHOT 2>/dev/null)
  if [[ -n $host && $host != - ]]; then
    local -a g=( ${(f)"$(ssh -G "$host" 2>/dev/null)"} )
    addr=${${(M)g:#hostname *}#hostname } port=${${(M)g:#port *}#port }
  fi
  trap 'int=1' INT
  while :; do
    if [[ -n $addr ]] && ! nc -z -w 2 "$addr" "${port:-22}" >/dev/null 2>&1; then
      (( int )) && { outcome=interrupted; break }
      printf '\r\e[K%s' "ds: waiting for $host — $(_dp_dur $(( EPOCHREALTIME - t0 ))) (Ctrl-C to stop)" >&2
      sleep 2
      (( int )) && { outcome=interrupted; break }
      continue
    fi
    printf '\r\e[K%s' "ds: $host answers, checking $id…" >&2
    _dp_snapshot_refresh >/dev/null 2>&1
    (( int )) && { outcome=interrupted; break }
    st=$(_dp_snap_state "$id")
    case $st in
      running) outcome=ok; break ;;
      # TCP open without a probe result does not establish readiness.
      unknown|'') sleep 2; (( int )) && { outcome=interrupted; break } ;;
      *) outcome=stopped; break ;;
    esac
  done
  printf '\r\e[K' >&2
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  local -i failed=1
  [[ $outcome == ok ]] && failed=0
  _dp_log reconnect $ms $failed "id=$id" "reason=$reason" "outcome=$outcome"
  case $outcome in
    ok)          print -u2 -P "%F{green}ds: $id — back after $(_dp_dur $(( ms / 1000 ))), reattaching.%f" ;;
    stopped)     print -u2 "ds: $id is ${st} now — not starting it again; \`ds $id\` if you want it back." ;;
    interrupted) print -u2 "ds: stopped waiting; \`ds $id\` reattaches." ;;
  esac
  [[ $outcome == ok ]]
}

# Where new workspaces come from. The registry is public; the provider is left
# empty here so devpod's own default applies, and the private layer overrides it
# with the work host.
: ${DP_IMAGE:=ghcr.io/cosmdandy/devcontainer}
: ${DP_PROVIDER:=}
# Who to be inside a container. The image bakes this user in, but a repository
# carrying its own devcontainer.json without remoteUser drops it, and devpod
# then falls back to root.
: ${DP_USER:=$USER}

: ${DPKEY_ITEM:=host-age-key}   # starting fzf query, not a fixed choice
: ${DPKEY_FIELD:=}              # non-empty → read a custom field (rbw get -f)
: ${DPKEY_FILTER:=age}          # how rbw entries are filtered; empty → show all

# Use the generated `<id>.devpod` entry for OpenSSH multiplexing and configured agent selection;
# report a missing entry rather than switching routes.
ds() {
  emulate -L zsh
  local id
  if (( $# )); then id=$1; shift; else id=$(_dp_pick) || return 1; fi
  [[ -z $id ]] && { print -u2 "ds: no workspace selected"; return 1 }

  local _t0=$EPOCHREALTIME
  local _master=$(_dp_master_state "$id")
  local -i ms rc
  # NOTE: Do not enter tmux for a one-off command.
  local _mode=$(_dp_tmux_mode) _enter=
  if [[ $_mode != off ]] && (( ! $# )); then
    # NOTE: Use the helper only if executable. Refresh the stable agent socket before attaching
    # existing panes; preserve a responsive link (including an empty agent).
    _enter='S=$HOME/.ssh/ssh_auth_sock; if [ -n "$SSH_AUTH_SOCK" ] && [ "$SSH_AUTH_SOCK" != "$S" ]; then '
    # NOTE: Bound the liveness check; a disconnected forwarded socket may hang. Keep `timeout`
    # and its argument separate for remote zsh.
    _enter+='if command -v timeout >/dev/null 2>&1; then SSH_AUTH_SOCK=$S timeout 2 ssh-add -l; '
    _enter+='else SSH_AUTH_SOCK=$S ssh-add -l; fi >/dev/null 2>&1; case $? in 0|1) : ;; '
    _enter+='*) mkdir -p -m 700 "$HOME/.ssh" && ln -sf "$SSH_AUTH_SOCK" "$S";; esac; fi; '
    # NOTE: TERM is normalised BEFORE the script is exec'd, not after. This runs
    # as a non-interactive shell, so .zshrc never corrects an unknown
    # xterm-ghostty and tmux refuses to start on one — and the container's own
    # copy of the script cannot be relied on to do it, because a clone that
    # predates the fix still gets exec'd. Seen exactly that: five
    # "missing or unsuitable terminal: xterm-ghostty" from a stale clone, while
    # the correction sat in the fallback branch that an existing script skips.
    _enter+='infocmp "$TERM" >/dev/null 2>&1 || export TERM=xterm-256color; '
    local _script='$HOME/dotfiles/tools/devpod/tmux-enter.sh'
    _enter+="if [ -x $_script ]; then exec $_script $id '' ${WORKSPACE_AGENT:-pi}; fi; "
    # NOTE: a container without tmux is not an error — the flag means "tmux
    # when there is tmux". Without this the entry died with "command not found:
    # tmux" and dropped the user back on the mac, which is a worse outcome than
    # the plain shell they would have got with the flag off.
    _enter+='command -v tmux >/dev/null 2>&1 || exec "${SHELL:-/bin/sh}" -l; '
    _enter+="exec tmux new-session -A -s $id"
  fi
  if ! ssh -G "${id}.devpod" 2>/dev/null | grep -qi '^proxycommand.*devpod'; then
    print -u2 "ds: no ssh entry for $id — devpod did not configure it; rebuild it from \`dp\` (Ctrl-R)."
    _dp_log session 0 1 "id=$id" "reason=no-ssh-entry"
    return 1
  fi
  local _state=$(_dp_snap_state "$id")
  # NOTE: Allow longer for the initial connection because DevPod may inject its agent.
  local -i _patience=5
  if [[ $_state == (exited|created) ]]; then
    print -u2 -n "ds: $id is stopped — starting it… "
    if _dp_start_container "$id"; then
      print -u2 "up."
      _state=running _patience=30
      _dp_refresh_async
    else
      # If direct start fails, the normal DevPod entry can still start it.
      print -u2 "could not; devpod will start it, which can take minutes."
    fi
  fi
  # rc=255 alone does not say whether the network went, the server hung up or
  # the tab was closed — the one line ssh prints on the way out does. Its
  # stderr is teed to a file so it still reaches the screen as it happens.
  # NOTE: a pipeline, not `2> >(tee …)`: zsh does not wait for a process
  # substitution, and the file could be read before tee has written it.
  # stdout goes around the pipe via fd 3, so ssh still sees a terminal.
  # NOTE: no_multios, or `2>&1 1>&3` sends stdout to BOTH the pipe and fd 3 —
  # every byte of the session printed twice. And one pipeline for both cases:
  # $pipestatus read after an `if` holds the if's status, not ssh's.
  setopt local_options no_multios
  local _err=${TMPDIR:-/tmp}/ds.$$.err _last _reason
  local -a _cmd=(ssh "${id}.devpod" "$@") _why _lines
  [[ -n $_enter ]] && _cmd=(ssh -t "${id}.devpod" "$_enter")
  # Reconnect dropped tmux entries only; never replay a one-off command. A fast initial failure
  # is reported; cap repeated post-reconnect failures.
  local -i _tries=0 _quick=0 _auto
  local _cause
  while :; do
    # NOTE: Use the short timeout only for a running container.
    [[ $_state == running ]] && _dp_warm "$id" $_patience "$_master"
    { $_cmd 2>&1 1>&3 3>&- | tee -- $_err >&2; rc=${pipestatus[1]} } 3>&1
    (( ms = (EPOCHREALTIME - _t0) * 1000 ))
    # NOTE: After a drop, reset terminal reports; leave the alternate screen last.
    (( rc != 0 )) && [[ -n $_enter && -t 1 ]] \
      && printf '\e[?2031l\e[?1004l\e[?1000l\e[?1002l\e[?1003l\e[?1006l\e[>4m\e[?25h\e[0m\e[?1049l'
    _why=() _reason= _last= _cause=
    if (( rc == 255 )); then
      # NOTE: Split into an array before indexing the last line; scalar context can index a
      # character.
      _lines=( ${(f)"$(<$_err)"} )
      _last=${_lines[-1]}
      _reason=$(_dp_drop_reason "$_last")
      _why=("reason=$_reason" "msg=${${${_last//$'\r'/}//[[:space:]]/_}[1,120]}")
      if [[ $_reason == master-lost ]]; then
        _cause=$(_dp_master_cause "$id")
        [[ -n $_cause ]] && _why+=("cause=${${${_cause//$'\r'/}//[[:space:]]/_}[1,120]}")
      fi
    fi
    rm -f -- $_err
    _dp_log session $ms $(( rc == 0 ? 0 : 1 )) "id=$id" path=fast "master=$_master" "rc=$rc" "tmux=$_mode" "try=$_tries" $_why
    (( rc == 255 )) || break
    _auto=0
    if [[ -n $_enter && $_reason == (timeout|broken-pipe|proxy-closed|remote-closed|connect-failed|master-lost) ]]; then
      (( ms >= 20000 )) && _quick=0 || (( _quick++ ))
      if (( ms >= 20000 )) && [[ $_reason != connect-failed ]]; then _auto=1
      elif (( _tries && _quick <= 5 )); then _auto=1; fi
    fi
    _dp_drop_verdict "$id" $ms "$_reason" "$_last" ${_auto:#0}
    [[ -n $_cause ]] && print -u2 -r -- "    cause: $_cause"
    (( _auto )) || break
    _dp_await_workspace "$id" "$_reason" || break
    (( _tries++ ))
    _master=$(_dp_master_state "$id")
    _state=running _patience=5
    _t0=$EPOCHREALTIME
  done
  # Exit mode closes the tab only after success, so failures stay visible.
  [[ $_mode == exit && -n $_enter ]] && (( rc == 0 )) && exit $rc
  return $rc
}

# Stopping one, the short way. A function and not an alias so that a bare `dps`
# can open the picker, the way `ds` does.
dps() {
  emulate -L zsh
  local -a ids
  if (( $# )); then
    ids=("$@")
  else
    local out
    out=$(_dp_pick -m) || return 1
    ids=(${(f)out})
  fi
  ids=(${ids:#})
  (( $#ids )) || { print -u2 "dps: no workspace selected"; return 1 }
  _dp_stop $ids
}

typeset -g _DP_MUTED=$'\e[38;2;88;110;117m'
typeset -g _DP_GREEN=$'\e[38;2;133;153;0m'
typeset -g _DP_BLUE=$'\e[38;2;38;139;210m'
typeset -g _DP_CYAN=$'\e[38;2;42;161;152m'
typeset -g _DP_YELLOW=$'\e[38;2;181;137;0m'
typeset -g _DP_RED=$'\e[38;2;220;50;47m'
typeset -g _DP_FAINT=$'\e[2m'
typeset -g _DP_OFF=$'\e[0m'
typeset -g _DP_FZF_SEARCH=(--prompt='  ' --ghost='filter workspaces' --pointer='' --marker='• ' --color='marker:#dc322f')

# ── the prepared snapshot ─────────────────────────────────────────────────────
# Draw from disk and refresh behind the picker instead of blocking on host probes.
typeset -g DP_CACHE_DIR=${XDG_CACHE_HOME:-$HOME/.cache}/devpod
typeset -g DP_SNAPSHOT=$DP_CACHE_DIR/snapshot.tsv
# Enforce cache age for callers that cannot redraw.
: ${DP_CACHE_TTL:=15}

# NOTE: the real pid, not $$. A forked subshell in zsh keeps the PARENT's $$, so
# two background refreshes started from one terminal would write to the same
# temp file and one of them would move a half-written table into place.
zmodload -F zsh/system p:sysparams 2>/dev/null

# NOTE: and the pid is not enough for the row files either. Those names are
# built by the interactive shell BEFORE it forks, so every `dp` in one terminal
# would reuse them — and a picker aborted with Esc leaves its refresh running,
# which then writes into the next picker's file while that one is reading it.
# One counter per run keeps them apart.
typeset -gi _DP_RUN=0

_dp_cache_dir() {
  [[ -d $DP_CACHE_DIR ]] && return 0
  mkdir -p -- $DP_CACHE_DIR
}

# Read DevPod workspace and provider metadata from local records to avoid CLI calls on the
# picker path.
_dp_meta() {
  emulate -L zsh
  setopt localoptions pipefail
  local root=$HOME/.devpod/contexts dir
  # An unreadable parent looks just like an empty glob.
  for dir in "$root" "$root"/*(/N) "$root"/*/workspaces(/N) "$root"/*/workspaces/*(/N); do
    [[ -r $dir && -x $dir ]] || return 1
  done
  local -a files=("$root"/*/workspaces/*/workspace.json(N))
  (( $#files )) || return 0
  for dir in $files; do [[ -s $dir ]] || return 1; done
  jq -er '[.id, (.uid // "-"), (.provider.name // "-"),
          (.provider.options.HOST.value // "-"),
          (.lastUsed // "-"),
          (.source.gitRepository // .source.localFolder // "-"),
          (.devContainerImage // "-")] | @tsv' $files 2>/dev/null \
    | sort -t$'\t' -k5,5r
}

# Probe once per host; join Docker labels to local workspace UIDs.
_dp_probe_one() {
  emulate -L zsh
  local host=$1 t=$2 probe=$3
  local t0=$EPOCHREALTIME
  if [[ $host == LOCAL ]]; then
    sh "$probe" > "$t" 2>/dev/null
  else
    # NOTE: Bound stalled probes with probe-only keepalives. `ControlMaster=no` may reuse a
    # master but must not create one with the probe's shorter timeout.
    ssh -o BatchMode=yes -o ConnectTimeout=5 -o ControlMaster=no \
      -o ServerAliveInterval=2 -o ServerAliveCountMax=2 \
      -T "$host" 'sh -s' < "$probe" > "$t" 2>/dev/null
  fi
  local -i rc=$? ms
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  # A complete `#ok` sentinel distinguishes a usable response from an interrupted one.
  local -i ok=1
  grep -q '^#ok$' "$t" 2>/dev/null && ok=0
  _dp_log probe $ms $ok "host=$host" "rc=$rc"
}

_dp_state() {
  emulate -L zsh
  # NOTE: Suppress background job notices over the picker.
  setopt local_options no_monitor
  local -A hosts
  local id uid prov host rest
  while IFS=$'\t' read -r id uid prov host rest; do
    # NOTE: `-` denotes the local provider; empty columns would shift fields.
    [[ $host == - ]] && host=
    hosts[${host:-LOCAL}]=1
  done < <(_dp_meta)
  # NOTE: --filter is not cosmetic. Listing every container costs 464 ms on a
  # machine with a normal amount of docker on it; asking the daemon to filter by
  # the label we are going to read anyway costs 34 ms. Containers without the
  # label are not devpod's and were never wanted here.
  # NOTE: a script piped to the host, not a command string. It also asks each
  # RUNNING container whether its secrets are in place — that needs quotes
  # inside quotes inside ssh, which is exactly where inline commands break.
  # Costs ~170 ms more per host (one `docker exec` per running container), and
  # that is affordable only because collection happens behind the picker.
  local probe=${DOTFILES_DIR:-$HOME/.dotfiles}/tools/devpod/probe-host.sh
  [[ -r $probe ]] || return 1
  # NOTE: hosts are asked in PARALLEL. Sequentially the wall clock is the sum of
  # every provider — 261 ms for the local docker plus 140 ms over ssh — while
  # nothing here depends on anything else.
  # NOTE: not mktemp. Two forks of an external binary cost ~8 ms of an ~80 ms
  # collection; the cache directory is ours, and the pid plus a counter keeps
  # concurrent refreshes apart without asking anyone.
  _dp_cache_dir || return 1
  # NOTE: host names kept in a parallel array. Iterating ${(k)hosts} twice and
  # trusting the order to match is the kind of assumption that holds until it
  # does not, and the failure would pin one host's outage on another.
  local -a tmps hnames
  local t
  local -i n=0
  for host in ${(k)hosts}; do
    (( n++ ))
    t=$DP_CACHE_DIR/state.${sysparams[pid]:-$$}.$n
    tmps+=("$t"); hnames+=("$host")
    _dp_probe_one "$host" "$t" "$probe" &
  done
  wait
  # NOTE: No sentinel means unknown, not no containers.
  local -i i
  for (( i = 1; i <= $#tmps; i++ )); do
    if grep -q '^#ok$' "$tmps[$i]" 2>/dev/null; then
      grep -v '^#ok$' "$tmps[$i]" 2>/dev/null
    else
      print -r -- "!down	$hnames[$i]"
    fi
  done
  (( $#tmps )) && rm -f "${tmps[@]}"
}

# Share one snapshot with preview subprocesses; sort by full timestamp before showing date only.
_dp_snapshot() {
  emulate -L zsh
  local out=${1:-/dev/stdout}
  local -A state_of image_of seen sec_of
  local id uid prov host st im line src date want
  local -a meta

  # Fetch metadata once; the state probe below is unnecessary without any workspaces.
  local records
  records=$(_dp_meta) || return 1
  if [[ -z $records ]]; then
    : > "$out"
    return $?
  fi
  meta=(${(f)records})
  local -A host_down
  while IFS=$'\t' read -r uid st im sec; do
    [[ $uid == '!down' ]] && { host_down[$st]=1; continue }
    [[ -n $uid ]] && { state_of[$uid]=$st; image_of[$uid]=$im; sec_of[$uid]=$sec }
  done < <(_dp_state)
  {
    for line in $meta; do
      IFS=$'\t' read -r id uid prov host date src im <<< "$line"
      seen[$id]=1
      # Empty TSV fields shift columns in picker readers. Field 11 follows the probe flag order;
      # use a placeholder when no flags arrived. A silent host is unknown, not absent.
      local st_now=${state_of[$uid]}
      if [[ -z $st_now ]]; then
        [[ -n ${host_down[${host:-LOCAL}]} || -n ${host_down[LOCAL]} && $host == - ]] \
          && st_now=unknown || st_now=absent
      fi
      # The profile is the image tag and nothing else. It used to come from the
      # catalog, which meant a workspace made by `dp new` had none at all — and
      # the tag was sitting right there in the workspace's own record.
      local prof=-
      [[ $im == *:* ]] && prof=${im##*:}
      printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$id" "$st_now" "${prov:--}" "${host:--}" \
        "${uid:--}" "${image_of[$uid]:--}" "${date[1,10]:--}" "${src:--}" \
        "$prof" "${src:--}" "${sec_of[$uid]:---}"
    done
  } > $out
}

# Rebuild the cached snapshot.
# NOTE: one mv and not a `>` into the live file. mv within a directory is
# atomic, so a picker or a preview reading the cache at that moment gets the old
# table or the new one and never half of each — which is the whole reason
# several refreshes may run at once without a lock.
_dp_snapshot_refresh() {
  emulate -L zsh
  _dp_cache_dir || return 1
  local part=$DP_SNAPSHOT.${sysparams[pid]:-$$}
  local t0=$EPOCHREALTIME
  local -i ms
  if ! _dp_snapshot "$part"; then
    (( ms = (EPOCHREALTIME - t0) * 1000 ))
    _dp_log snapshot $ms 1 reason=collect-failed
    rm -f -- $part
    return 1
  fi

  local -i rows=${#${(f)"$(< $part)"}}
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  _dp_log snapshot $ms 0 "rows=$rows"
  mv -f -- $part $DP_SNAPSHOT
  _dp_opens_refresh
}

# How often each workspace was entered over the last 30 days, so the pickers can
# put the habitual ones first inside a state group. One `ds` is one visit: its
# session row with try=0 — the retries after a drop are the same visit. A
# rolling window, so last month's project sinks once it is no longer opened.
# NOTE: computed here, behind the picker, and handed over as a small file: the
# log runs to megabytes, and an awk over it on every opening would double what
# drawing the picker costs.
_dp_opens_refresh() {
  emulate -L zsh
  # NOTE: the temp name is fixed here, not written inline in the redirection: a
  # redirection is expanded in the forked child, where sysparams[pid] is the
  # child's pid, so awk wrote one file and mv looked for another.
  local since out=$DP_CACHE_DIR/opens.tsv
  local part=$out.${sysparams[pid]:-$$}
  local -a logs=( $DP_LOG(N) $DP_LOG.1(N) )
  (( $#logs )) || return 0
  strftime -s since '%Y-%m-%d' $(( EPOCHSECONDS - 30 * 86400 ))
  awk -F'\t' -v since=$since '
    $2 == "session" && $1 >= since && $5 !~ /try=[1-9]|reason=no-ssh-entry/ {
      n = split($5, a, " ")
      for (i = 1; i <= n; i++) if (a[i] ~ /^id=/) c[substr(a[i], 4)]++
    }
    END { for (k in c) print k "\t" c[k] }' $logs > $part && mv -f -- $part $out
}

# Make sure $DP_SNAPSHOT is worth reading, rebuilding it only when it is missing
# or older than $1 seconds. 0 — the cache was good, 2 — it was just rebuilt, so
# the caller has nothing left to prefetch.
_dp_snapshot_use() {
  emulate -L zsh
  _dp_cache_dir || return 1
  local -i age=${1:-$DP_CACHE_TTL}
  local -a good=( $DP_SNAPSHOT(N.ms-$age) )
  (( $#good )) && [[ -f $DP_SNAPSHOT ]] && return 0
  _dp_snapshot_refresh || return 1
  return 2
}

# Collect for the NEXT run — and, when a picker is waiting, for the redraw it is
# about to do: with an argument the fresh rows land in that file, which is what
# fzf's reload-sync is blocking on.
# NOTE: >/dev/null is not tidiness. A background job inherits the caller's
# stdout, and `x=$(_dp_rows)` waits for EVERY writer of that pipe to close — so
# without this the refresh is paid for synchronously after all, just less
# visibly, and `dp` sits there for as long as the ssh takes.
# NOTE: no lock. Two refreshes racing cost one extra ssh and nothing else: each
# writes its own file and lands it with a single mv.
_dp_refresh_async() {
  emulate -L zsh
  # NOTE: no_monitor, or the job number is printed on top of the picker.
  setopt local_options no_monitor
  local rows=$1
  if [[ -n $rows ]]; then
    # NOTE: `;` and not `&&` after the refresh. A failed one still hands the
    # picker its rows back — the same ones — because that reload is also what
    # re-asks the header, which would otherwise say "refreshing" forever.
    { _dp_snapshot_refresh; \
        _dp_rows "$DP_SNAPSHOT" > $rows.part \
        && mv -f -- $rows.part $rows } >/dev/null 2>&1 &!
  else
    # NOTE: a floor, so that `dp ls` in a loop does not start a refresh per
    # iteration. A picker is exempt — it is waiting for the rows file and a skip
    # would leave it on the fallback.
    local -a hot=( $DP_SNAPSHOT(N.ms-${DP_REFRESH_FLOOR:-3}) )
    (( $#hot )) && return 0
    _dp_snapshot_refresh >/dev/null 2>&1 &!
  fi
}

_dp_rows() {
  emulate -L zsh
  local snap=$1
  if [[ -z $snap ]]; then
    local rc
    _dp_snapshot_use
    rc=$?
    (( rc == 1 )) && return 1
    snap=$DP_SNAPSHOT
    (( rc == 0 )) && _dp_refresh_async
  fi
  [[ -f $snap ]] || return 1
  [[ -s $snap ]] || return 0
  local -a lines=(${(f)"$(< $snap)"})
  (( $#lines )) || return 0

  local -i w=0
  local line
  local -a c
  for line in $lines; do
    c=(${(ps:\t:)line}); (( ${#c[1]} > w )) && w=${#c[1]}
  done

  # Order by state group, recent visit count descending, then snapshot recency; put already-open
  # sessions last.
  # Prefer active job state to the last snapshot.
  local jobs=$DP_CACHE_DIR/jobs
  local mark colour job jverb jstate

  # Count live client processes, not persistent masters or their ProxyCommands.
  local -A open
  local p
  local -a pw
  for p in ${(f)"$(ps -axo command= 2>/dev/null)"}; do
    pw=(${=p})
    case $pw[1] in
      ssh|*/ssh) pw=(${(M)pw:#*.devpod}); (( $#pw )) && (( open[${pw[1]%.devpod}]++ )) ;;
      devpod|*/devpod)
        [[ $pw[2] == ssh && $p != *--stdio* ]] || continue
        pw=(${pw[3,-1]:#-*}); (( $#pw )) && (( open[$pw[1]]++ )) ;;
    esac
  done

  local -A opens
  local oid on
  [[ -r $DP_CACHE_DIR/opens.tsv ]] && while IFS=$'\t' read -r oid on; do
    opens[$oid]=$on
  done < $DP_CACHE_DIR/opens.tsv

  local -a out keys
  local key
  local -i r
  for line in $lines; do
    c=(${(ps:\t:)line})
    job= r=3
    [[ -r $jobs/$c[1].status ]] && job=$(< $jobs/$c[1].status)
    if [[ -n $job ]]; then
      jverb=${job%%$'\t'*}; jstate=${job##*$'\t'}
      case $jstate in
        # NOTE: Use bare verbs for completed outcomes to fit the field.
        running) case $jverb in
                   stop)     mark='● stopping…' ;;
                   recreate) mark='● recreating…' ;;
                   *)        mark="● ${jverb}…" ;;
                 esac
                 colour=$_DP_YELLOW ;;
        partial) mark="⚠ ${jverb} partial"; colour=$_DP_YELLOW ;;
        *)       mark="✗ ${jverb} failed";  colour=$_DP_RED ;;
      esac
    else
      case $c[2] in
        running) if (( open[$c[1]] > 1 )); then mark="◉ open ×${open[$c[1]]}"; colour=$_DP_CYAN; r=4
                 elif (( open[$c[1]] )); then mark='◉ open';      colour=$_DP_CYAN; r=4
                 else mark='● running';                           colour=$_DP_GREEN; r=1; fi ;;
        exited)  mark='○ stopped';      colour=$_DP_BLUE; r=2 ;;
        unknown) mark='? host silent';   colour=$_DP_YELLOW ;;
        absent)  mark='⚠ no container'; colour=$_DP_YELLOW ;;
        # NOTE: Keep uncommon Docker states distinct from missing containers.
        *)       mark="⚠ ${c[2]}";       colour=$_DP_YELLOW ;;
      esac
    fi
    printf -v line "%-${w}s  %s%-18s%s  %s%s%s%s" \
      "$c[1]" "$colour" "$mark" "$_DP_OFF" \
      "$_DP_FAINT$_DP_MUTED" "${c[3]/#-/—}" "$_DP_OFF"
    out+=("$line")
    # Use fixed-width lexical keys to preserve group/visit/snapshot ordering.
    printf -v key '%d%05d%04d' $r $(( 99999 - ${opens[$c[1]]:-0} )) $#out
    keys+=("$key")
  done
  for key in ${(o)keys}; do
    print -r -- "$out[$(( 10#${key[-4,-1]} ))]"
  done
  return 0
}

# Read padded rows on stdin; emit selected first-column IDs; `-m` enables multiple selections.
_dp_choose() {
  emulate -L zsh
  local multi=0 tmux_footer=0 search=0
  while [[ $1 == -* ]]; do
    case $1 in
      -m) multi=1 ;;
      -s) search=1 ;;
      # `ds` owns the tmux landing choice; show it in this picker.
      -t) tmux_footer=1 ;;
    esac
    shift
  done
  local prompt=$1 header=$2
  local -a rows
  rows=(${(f)"$(cat)"})
  rows=(${rows:#})
  (( ${#rows} )) || return 1

  if (( $+commands[fzf] )); then
    local -a args
    # NOTE: Inherit layout from `FZF_DEFAULT_OPTS`; use `--ansi` and output field 1 so IDs stay
    # uncolored. Keep whitespace tokenization for padded rows.
    args=(--ansi --nth=1 --accept-nth=1 --prompt="$prompt" ${header:+--header=$header})
    (( search )) && args+=($_DP_FZF_SEARCH)
    (( multi )) && args+=(--multi --bind 'ctrl-a:select-all,ctrl-d:deselect-all')
    if (( tmux_footer )); then
      local fdot=${DOTFILES_DIR:-$HOME/.dotfiles}
      args+=(--footer="$($fdot/tools/devpod/footer.zsh $DP_TMUX_FLAG simple)"
             --footer-border=top
             --bind="ctrl-t:execute-silent($fdot/tools/devpod/toggle-tmux.sh $DP_TMUX_FLAG)+transform-footer($fdot/tools/devpod/footer.zsh $DP_TMUX_FLAG simple)")
    fi
    print -rl -- $rows | fzf "${args[@]}"
    return ${pipestatus[2]}
  fi

  # Without fzf, send the numbered menu to the tty; stdout carries selections. `EXTENDED_GLOB`
  # is required to strip SGR.
  setopt local_options extended_glob
  local -a plain=(${rows//$'\e'\[[0-9;]##m/})
  local -a names=(${plain%% *})
  local i
  for (( i = 1; i <= ${#names}; i++ )); do
    print -r -- "  $i) ${plain[i]}" > /dev/tty
  done
  # NOTE: Read answers from the tty; stdin has already supplied the rows.
  local reply n
  read "reply?$prompt" < /dev/tty || return 1
  [[ -z $reply ]] && return 1
  (( multi )) || reply=${reply%% *}
  for n in ${=reply}; do
    [[ $n == <-> ]] && (( n >= 1 && n <= ${#names} )) && print -r -- "${names[n]}"
  done
}

_dp_pick() {
  emulate -L zsh
  local -a rows
  rows=(${(f)"$(_dp_rows)"})
  (( ${#rows} )) || { print -u2 "no workspaces found"; return 1; }
  local hdr=$(${DOTFILES_DIR:-$HOME/.dotfiles}/tools/devpod/status.zsh $DP_SNAPSHOT)
  [[ $1 == -m ]] && hdr="Tab — mark, Ctrl-A — all${hdr:+  $hdr}"
  print -rl -- $rows | _dp_choose ${1:+-m} -s -t 'workspace> ' "$hdr"
}

_dp_pick_image() {
  emulate -L zsh
  printf '%-8s %s%s%s\n' \
    devops "$_DP_MUTED" 'IaC/K8s: terraform, ansible, kubectl, helm, talos' "$_DP_OFF" \
    core   "$_DP_MUTED" 'editor, shell, git, CI' "$_DP_OFF" \
    | _dp_choose 'image> ' 'image profile for the whole run'
}

# NOTE: List vault entry names only; fetch contents only for the selected entry.
_dp_pick_key() {
  emulate -L zsh
  local -a items
  items=(${(f)"$(rbw list 2>/dev/null | grep -i -- "$DPKEY_FILTER")"})
  (( ${#items} )) || {
    print -u2 "dpkey: no Bitwarden entry matched the «$DPKEY_FILTER» filter"
    print -u2 "       DPKEY_FILTER='' shows all of them"
    return 1
  }

  if (( $+commands[fzf] )); then
    print -rl -- $items \
      | fzf --prompt='age-key> ' \
            --query="$DPKEY_ITEM" \
            --header='private key; Ctrl-U — clear the query to see all'
  else
    local choice
    select choice in $items; do
      [[ -n $choice ]] && { print -r -- "$choice"; return 0; }
    done
    return 1
  fi
}

# Deliver the zone key separately so it can be restored after recreate.
dpkey() {
  emulate -L zsh
  setopt local_options pipefail

  # NOTE: Separate `local` from assignment to preserve picker failure.
  local id
  if (( $# )); then
    id=$1
  else
    id=$(_dp_pick) || return 1
  fi
  [[ -z $id ]] && { print -u2 "dpkey: no workspace selected"; return 1; }

  local item
  if (( $# > 1 )); then
    item=$2
  else
    item=$(_dp_pick_key) || return 1
  fi
  [[ -z $item ]] && { print -u2 "dpkey: no key selected"; return 1; }

  local key
  if [[ -n $DPKEY_FIELD ]]; then
    key=$(rbw get -f "$DPKEY_FIELD" "$item") || return 1
  else
    key=$(rbw get "$item") || return 1
  fi

  # NOTE: Reject empty output or a public key before writing the private-key file.
  if [[ $key != *AGE-SECRET-KEY-* ]]; then
    print -u2 "dpkey: entry «$item» holds no private age key."
    print -u2 "       A private one (AGE-SECRET-KEY-...) is required, not a public age1..."
    return 1
  fi

  local errfile
  errfile=$(mktemp) || return 1
  print -r -- "$key" \
    | _dp_exec "$id" 'install -D -m600 /dev/stdin "$HOME/.config/sops/age/keys.txt"' \
        2>"$errfile" >/dev/null
  local rc=$?
  unset key

  if (( rc != 0 )); then
    print -u2 "dpkey: key not delivered to $id"
    cat -- "$errfile" >&2
  else
    print "dpkey: zone key delivered to $id"
  fi
  rm -f "$errfile"
  return $rc
}

# Start a stopped container before running commands so image checks do not consume the SSH
# handshake timeout.
_dp_ensure_running() {
  emulate -L zsh
  local id=$1
  [[ $(_dp_snap_state "$id") == (exited|created) ]] || return 0
  print -u2 -n "$id is stopped — starting it… "
  if ! _dp_start_container "$id"; then
    print -u2 "could not; \`ds $id\` lets devpod start it, which can take minutes."
    return 1
  fi
  print -u2 "up."
  _dp_refresh_async
  _dp_warm "$id" 30 "$(_dp_master_state "$id")"
}

# Pass stdin through the generated SSH entry and reuse the `ds` master.
_dp_exec() {
  ssh -o BatchMode=yes -o ConnectTimeout=10 -T "${1}.devpod" "$2"
}

# Writes stdin to a 0600 file inside the workspace.
# NOTE: $dest is expanded on the REMOTE side, so pass it single-quoted.
_dp_put_file() {
  emulate -L zsh
  local id=$1 dest=$2
  local errfile rc
  errfile=$(mktemp) || return 1
  _dp_exec "$id" "install -D -m600 /dev/stdin \"$dest\"" 2>"$errfile" >/dev/null
  rc=$?
  (( rc != 0 )) && cat -- "$errfile" >&2
  rm -f "$errfile"
  return $rc
}

# Deliver the Claude OAuth token as a private file read by `.zshrc`, not as inspectable
# workspace environment.
: ${DPCLAUDE_ITEM:=claude-code-oauth-token}

_dp_put_claude() {
  emulate -L zsh
  local id=$1 token
  token=$(rbw get "$DPCLAUDE_ITEM" 2>/dev/null) || {
    print -u2 "claude: entry «$DPCLAUDE_ITEM» cannot be read from Bitwarden"
    return 1
  }
  # NOTE: Reject the wrong token type before writing it.
  if [[ $token != sk-ant-oat* ]]; then
    print -u2 "claude: «$DPCLAUDE_ITEM» is not an OAuth token (sk-ant-oat... expected)"
    return 1
  fi
  print -r -- "$token" | _dp_put_file "$id" '$HOME/.config/claude/token'
  local rc=$?
  unset token
  if (( rc != 0 )); then
    print -u2 "claude: token not delivered to $id"
    return $rc
  fi

  # NOTE: Interactive onboarding is separate from authentication.
  _dp_exec "$id" \
    'f=$HOME/.claude.json; [ -f "$f" ] || printf "{}" > "$f";
     t=$(mktemp) && jq ".hasCompletedOnboarding = true" "$f" > "$t" && mv "$t" "$f"' \
    < /dev/null 2>/dev/null >/dev/null \
    || print -u2 "claude: onboarding in $id not disabled — the CLI will ask to sign in"

  print "claude: token delivered to $id"
  return 0
}

# Store a dedicated container PAT in gh config for noninteractive callers; `GH_TOKEN` overrides
# config and blocks `auth login`. Do not reuse the Mac's broader OAuth token.
: ${DPGH_ITEM:=github-token}

_dp_put_github() {
  emulate -L zsh
  local id=$1 token
  token=$(rbw get "$DPGH_ITEM" 2>/dev/null) || {
    print -u2 "github: entry «$DPGH_ITEM» cannot be read from Bitwarden"
    return 1
  }
  if [[ $token != (ghp_|github_pat_)* ]]; then
    unset token
    print -u2 "github: «$DPGH_ITEM» is not a PAT (ghp_... or github_pat_... expected)"
    return 1
  fi

  # Pass the token on stdin, not argv. The legacy file is removed even if gh login fails.
  local errfile rc
  errfile=$(mktemp) || { unset token; return 1 }
  print -r -- "$token" | _dp_exec "$id" "
unset GH_TOKEN GITHUB_TOKEN
rm -f \"\$HOME/.config/dp/github.token\"
g=\$HOME/.nix-profile/bin/gh
[ -x \"\$g\" ] || g=\$(command -v gh) || { echo 'gh is not installed in the container' >&2; exit 3; }
\"\$g\" auth login --hostname github.com --with-token --git-protocol ssh --insecure-storage &&
chmod 600 \"\${GH_CONFIG_DIR:-\${XDG_CONFIG_HOME:-\$HOME/.config}/gh}/hosts.yml\"" \
    2>"$errfile" >/dev/null
  rc=$?
  unset token
  if (( rc != 0 )); then
    grep -v 'Error tunneling to container' "$errfile" >&2
    rm -f "$errfile"
    print -u2 "github: gh not logged in to github.com in $id"
    return $rc
  fi
  rm -f "$errfile"
  print "github: gh logged in to github.com in $id"
}

# Store token and host together in glab config; exported token settings override it.
: ${DPGL_ITEM:=gitlab-token}

_dp_put_gitlab() {
  emulate -L zsh
  local id=$1 token host
  token=$(rbw get "$DPGL_ITEM" 2>/dev/null) || {
    print -u2 "gitlab: entry «$DPGL_ITEM» cannot be read from Bitwarden"
    return 1
  }
  if [[ $token != glpat-* ]]; then
    unset token
    print -u2 "gitlab: «$DPGL_ITEM» is not a PAT (glpat-... expected)"
    return 1
  fi
  # Read the host from the vault URI; use an array so a one-line result is not indexed as a
  # character.
  local -a uris
  uris=(${(f)"$(rbw get --field uris "$DPGL_ITEM" 2>/dev/null)"})
  host=${${uris[1]#*://}%%[/:?#]*}
  if [[ -z $host ]]; then
    unset token
    print -u2 "gitlab: «$DPGL_ITEM» has no Website (e.g. https://gitlab.example.com)"
    return 1
  fi
  # NOTE: Validate a bare hostname before inserting it into remote shell text.
  if [[ ! $host =~ '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$' ]]; then
    unset token
    print -u2 "gitlab: Website of «$DPGL_ITEM» is not a hostname: $host"
    return 1
  fi

  if [[ $DPGL_ITEM == gitlab-token ]]; then
    local root=${DOTFILES_DIR:-$HOME/.dotfiles} script
    script=$(< "$root/tools/devpod/trust-gitlab.sh") || return 1
    _dp_exec "$id" "sh -c ${(qq)script} gitlab $host" < "$root/private/devpod/gitlab_known_hosts" || return 1
    print "gitlab: trusted SSH host key installed in $id"
  fi

  # NOTE: Use stdin and an explicit Nix executable path for non-login SSH. Use config storage
  # rather than a keyring so the probe can see it. Use SSH for Git and the PAT for the API.
  local errfile rc
  errfile=$(mktemp) || { unset token; return 1 }
  print -r -- "$token" | _dp_exec "$id" "
unset GITLAB_TOKEN GITLAB_HOST
g=\$HOME/.nix-profile/bin/glab
[ -x \"\$g\" ] || g=\$(command -v glab) || { echo 'glab is not installed in the container' >&2; exit 3; }
\"\$g\" auth login --hostname $host --stdin --git-protocol ssh --insecure-storage &&
\"\$g\" config set -g host $host &&
chmod 600 \"\${GLAB_CONFIG_DIR:-\${XDG_CONFIG_HOME:-\$HOME/.config}/glab-cli}/config.yml\"" \
    2>"$errfile" >/dev/null
  rc=$?
  unset token
  if (( rc != 0 )); then
    grep -v 'Error tunneling to container' "$errfile" >&2
    rm -f "$errfile"
    print -u2 "gitlab: glab not logged in to $host in $id"
    return $rc
  fi
  rm -f "$errfile"
  print "gitlab: glab logged in to $host in $id"
}

# Return the cached Docker state, or empty if absent from the snapshot.
_dp_snap_state() {
  emulate -L zsh
  [[ -s $DP_SNAPSHOT ]] || return 1
  awk -F'\t' -v i="$1" '$1==i{print $2; exit}' $DP_SNAPSHOT
}

# Read the recorded image and provider directly from workspace metadata.
_dp_ws_field() {
  emulate -L zsh
  local f=${HOME}/.devpod/contexts/default/workspaces/$1/workspace.json
  [[ -r $f ]] || return 1
  jq -r "$2 // empty" "$f" 2>/dev/null
}

# Resolve the build host before pulling; successful empty means local, failure means unknown.
_dp_provider_host() {
  emulate -L zsh
  local out
  out=$(devpod provider options "$1" --output json 2>/dev/null) || return 1
  print -r -- "$out" | jq -r '.HOST.value // empty' 2>/dev/null || return 1
}

# NOTE: Resolve only the chosen provider's host.
_dp_pick_provider() {
  emulate -L zsh
  local -a names
  names=(${(f)"$(devpod provider list --output json 2>/dev/null | jq -r 'keys[]')"})
  names=(${names:#})
  (( ${#names} )) || { print -u2 "no providers configured"; return 1 }
  (( ${#names} == 1 )) && { print -r -- $names[1]; return 0 }
  print -rl -- $names | _dp_choose 'provider> ' 'where to bring containers up'
}

# ── dp: one verb-driven entry point ───────────────────────────────────────────

# Where a new workspace comes from: a repository already in use here, or
# anything typed into the search line.
#
# The list used to be a fixed catalog, which meant a repository outside it could
# not be used at all without editing a file first — and editing a file is not
# something anyone does mid-thought. The search line is the way in: paste an
# https:// or ssh:// URL and it is taken verbatim.
_dp_pick_source() {
  emulate -L zsh
  local -a rows
  rows=(${(f)"$(_dp_meta | awk -F'\t' '$6 != "-" { c[$6]++ }
                  END { for (r in c) printf "%s\t%d\n", r, c[r] }' \
                | sort -t$'\t' -k2,2nr -k1,1)"})

  local -a display
  local line repo n
  local -i w=0
  for line in $rows; do
    repo=${line%%$'\t'*}
    (( ${#repo} > w )) && w=${#repo}
  done
  for line in $rows; do
    repo=${line%%$'\t'*}; n=${line##*$'\t'}
    display+=("$(printf "%-${w}s  %s%s%s" "$repo" \
                  "$_DP_MUTED" "$n in use" "$_DP_OFF")")
  done

  local hdr="new workspace «$1» — pick a repository, or paste a URL"
  if (( $+commands[fzf] )); then
    local out
    out=$(print -rl -- $display | fzf --ansi --nth=1 --accept-nth=1 \
            --print-query --prompt='repository> ' --header="$hdr")
    # Prefer the selected row; use the query if nothing matched.
    local -a lines=("${(@f)out}")
    [[ -n $lines[2] ]] && { print -r -- $lines[2]; return 0 }
    [[ -n $lines[1] ]] && { print -r -- $lines[1]; return 0 }
    return 1
  fi

  local i
  for (( i = 1; i <= ${#rows}; i++ )); do
    print -r -- "  $i) ${rows[i]%%$'\t'*}" > /dev/tty
  done
  local reply
  read "reply?repository (number or URL): " < /dev/tty || return 1
  [[ -z $reply ]] && return 1
  if [[ $reply == <-> ]] && (( reply >= 1 && reply <= ${#rows} )); then
    print -r -- "${rows[reply]%%$'\t'*}"
  else
    print -r -- "$reply"
  fi
}

# NOTE: Refresh the floating image tag on the build host, not necessarily this machine.
_dp_pull() {
  emulate -L zsh
  local provider=$1 tag=$2 host
  if ! host=$(_dp_provider_host "$provider"); then
    print -u2 "⚠ provider host for $provider unknown — pull skipped"
    return 0
  fi
  local t0=$EPOCHREALTIME
  local -i rc=0 ms
  local -a cmd
  if [[ -n $host ]]; then
    cmd=(ssh -o BatchMode=yes -o ConnectTimeout=5 -T "$host"
         "docker pull ${DP_IMAGE}:${tag}")
  else
    cmd=(docker pull "${DP_IMAGE}:${tag}")
  fi
  # NOTE: Show pull progress interactively; keep detached logs quiet.
  if [[ -t 1 ]]; then
    print -r -- "⇣ pull ${DP_IMAGE}:${tag}${host:+ on $host}"
    "${cmd[@]}"
  else
    "${cmd[@]}" >/dev/null 2>&1
  fi
  rc=$?
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  _dp_log pull $ms $(( rc == 0 ? 0 : 1 )) "tag=$tag" "host=${host:-local}" "rc=$rc"
  (( rc == 0 )) || print -u2 "⚠ pull ${DP_IMAGE}:${tag} failed — will run on the local tag"
}

# Shared flags for workspace ID, source, image and provider.
_dp_up_one() {
  emulate -L zsh
  local id=$1 repo=$2 profile=${3:-core} provider=${4:-$DP_PROVIDER}
  local -a args=("$repo" --id "$id" --devcontainer-image "${DP_IMAGE}:${profile}")
  [[ -n $provider ]] && args+=(--provider "$provider")
  # NOTE: Keep work variables out of `--workspace-env-file`; see `_dp_put_workenv`.
  local t0=$EPOCHREALTIME
  devpod up "${args[@]}"
  local -i rc=$? ms
  (( ms = (EPOCHREALTIME - t0) * 1000 ))
  _dp_log up $ms $(( rc == 0 ? 0 : 1 )) "id=$id" "profile=$profile" "rc=$rc"
  return $rc
}

# Returns query, key, then selected IDs on separate lines,
_dp_pick_action() {
  emulate -L zsh
  setopt local_options no_monitor
  _dp_cache_dir || return 1
  _dp_log_roll
  local _t0=$EPOCHREALTIME
  local -i _ms
  local dot=${DOTFILES_DIR:-$HOME/.dotfiles}
  # Generate the footer so Ctrl-T can repaint landing mode.
  local _dp_footer=$($dot/tools/devpod/footer.zsh $DP_TMUX_FLAG)
  (( _DP_RUN++ ))
  local tag=${sysparams[pid]:-$$}.$_DP_RUN
  local base=$DP_CACHE_DIR/rows.$tag fresh=$DP_CACHE_DIR/rows.$tag.fresh
  # Row files and half-written snapshots belong to one run in flight, so
  # anything this old is left over from a run that was killed — closing the
  # terminal on an open picker takes its background refresh down with it.
  rm -f -- $DP_CACHE_DIR/rows.*(N.mm+5) $DP_SNAPSHOT.*(N.mm+5) \
           $base $fresh $fresh.part
  # NOTE: state files are swept on a much longer leash. Their writer holds the
  # fd open for as long as its ssh takes, and unlinking one underneath it does
  # NOT fail loudly — the collection just comes back short and every container
  # on that host is recorded as missing.
  rm -f -- $DP_CACHE_DIR/state.*(N.mm+60)

  # An empty snapshot is valid: Ctrl-N creates from the query, not a selected row.
  local _cached=yes
  [[ -f $DP_SNAPSHOT ]] || { _cached=no; _dp_snapshot_refresh || return 1 }
  _dp_rows "$DP_SNAPSHOT" > $base || return 1
  _dp_refresh_async "$fresh"

  # NOTE: Use `reload-sync` to retain cached rows; unbind `load` first to avoid a loop. Use
  # ID-based marks without blocking query tracking. The space in `--info` suppresses the refresh
  # spinner. Recreate/delete require a yes selection; stop is reversible. Jobs run detached so
  # the picker stays open.
  local jobs=$DP_CACHE_DIR/jobs
  mkdir -p -- $jobs
  local runner=$dot/tools/devpod/run-job.zsh
  # Clear confirmation on each opening so a canceled action cannot be accepted later.
  local cstate=$DP_CACHE_DIR/confirm.$tag ctargets=$DP_CACHE_DIR/targets.$tag
  rm -f -- $cstate $ctargets $DP_CACHE_DIR/confirm.*(N.mm+60) $DP_CACHE_DIR/targets.*(N.mm+60)
  local confirm=$dot/tools/devpod/confirm.zsh
  local -i _rows=${#${(f)"$(< $base)"}}
  (( _ms = (EPOCHREALTIME - _t0) * 1000 ))
  _dp_log picker $_ms 0 "cached=$_cached" "rows=$_rows"
  local _hdr=$($dot/tools/devpod/status.zsh $DP_SNAPSHOT)
  local _t_open=$EPOCHREALTIME
  local -a search=("${_DP_FZF_SEARCH[@]}")
  [[ -s $base ]] || search+=(--ghost='type a workspace name, then Ctrl-N')
  local out
  out=$(fzf --ansi --nth=1 --accept-nth=1 --multi --id-nth=1 \
      --print-query --expect=ctrl-n,ctrl-s \
      "${search[@]}" \
      --info='inline-right: ' \
      ${_hdr:+--header=$_hdr} \
      --bind="load:transform-header($dot/tools/devpod/status.zsh $DP_SNAPSHOT)+reload-sync($dot/tools/devpod/await-rows.zsh $fresh $base)" \
      --bind="ctrl-x:execute-silent($runner stop $jobs $fresh {+1})" \
      --bind="ctrl-r:transform($confirm arm recreate $cstate $ctargets {+1})" \
      --bind="ctrl-d:transform($confirm arm delete $cstate $ctargets {+1})" \
      --bind="enter:transform($confirm run $cstate $ctargets {q} $base $jobs $fresh $runner $DP_TMUX_FLAG)" \
      --bind="ctrl-l:execute($dot/tools/devpod/show-log.zsh $jobs {1})" \
      --bind="ctrl-t:execute-silent($dot/tools/devpod/toggle-tmux.sh $DP_TMUX_FLAG)+transform-footer($dot/tools/devpod/footer.zsh $DP_TMUX_FLAG)" \
      --preview="$dot/tools/devpod/preview.zsh {1} $DP_SNAPSHOT $jobs" \
      --preview-window='right,46%,border-left' \
      --footer="$_dp_footer" \
      --footer-border=top < $base)
  local rc=$?
  (( _ms = (EPOCHREALTIME - _t_open) * 1000 ))
  _dp_log picker-close $_ms $(( rc == 0 ? 0 : 1 )) "rc=$rc"
  rm -f -- $base $fresh $fresh.part
  # NOTE: 130 is cancel; 1 can still carry a new-workspace query.
  (( rc == 130 )) && return 1
  print -r -- "$out"
}

_dp_new() {
  emulate -L zsh
  local id=$1 repo=$2 profile=$3 provider=$4
  if [[ -z $id ]]; then
    print -u2 "dp new: a name for the new workspace is required"
    return 1
  fi
  if devpod list --output json 2>/dev/null | jq -e --arg i "$id" \
       'map(select(.id == $i)) | length > 0' >/dev/null; then
    print -u2 "dp new: workspace «$id» already exists — dp in $id"
    return 1
  fi
  # Collect input before starting the build.
  if [[ -z $repo ]]; then
    repo=$(_dp_pick_source "$id") || return 1
    [[ -z $repo ]] && return 1
  fi
  if [[ -z $profile ]]; then
    profile=$(_dp_pick_image) || return 1
    [[ -z $profile ]] && profile=core
  fi
  if [[ -z $provider ]]; then
    provider=$(_dp_pick_provider) || return 1
  fi
  _dp_auto_check "$id" new || return $?
  print "▲ $id ← $repo ($profile${provider:+, $provider})"
  _dp_pull "$provider" "$profile"
  # NOTE: A failed `up` can leave a partially provisioned workspace; report the partial state.
  if ! _dp_up_one "$id" "$repo" "$profile" "$provider"; then
    print -u2 "dp new: «$id» did not come up fully. The workspace may still exist —" \
              "check «dp doctor $id» and fix it with «dp recreate $id»."
    return 1
  fi
  _dp_restore_secrets "$id"
}

# The picker calls this detached delete handler only after confirmation.
_dp_delete() {
  emulate -L zsh
  local id
  local t0
  local -i rc ms
  for id in "$@"; do
    [[ -z $id ]] && continue
    print "✗ $id"
    t0=$EPOCHREALTIME
    rc=0
    devpod delete "$id" || rc=$?
    (( ms = (EPOCHREALTIME - t0) * 1000 ))
    _dp_log delete $ms $(( rc == 0 ? 0 : 1 )) "id=$id" "rc=$rc"
  done
}

# Stop retains workspace home. Recreate uses the recorded workspace and reapplies its stored
# image override.
_dp_stop() {
  emulate -L zsh
  local id state
  for id in "$@"; do
    [[ -z $id ]] && continue
    # NOTE: Skip stop only for a fresh `exited` state. Running, unknown, and stale states do not
    # suppress the request.
    local -a fresh_snap=( $DP_SNAPSHOT(Nms-60) )
    state=
    (( $#fresh_snap )) && state=$(_dp_snap_state "$id")
    if [[ $state == exited ]]; then
      print "■ $id is already stopped"
      _dp_log stop 0 0 "id=$id" skipped=already-stopped
      continue
    fi
    print "■ $id"
    local t0=$EPOCHREALTIME
    local -i rc=0 ms
    devpod stop "$id" || { rc=$?; print -u2 "⚠ stop $id failed" }
    (( ms = (EPOCHREALTIME - t0) * 1000 ))
    _dp_log stop $ms $(( rc == 0 ? 0 : 1 )) "id=$id" "rc=$rc"
  done
}

_dp_recreate() {
  emulate -L zsh
  local id=$1
  [[ -z $id ]] && return 1
  _dp_auto_check "$id" recreate || return $?
  local _t0=$EPOCHREALTIME
  local -i _ms
  local image=$(_dp_ws_field "$id" .devContainerImage)
  local -a args=("$id" --recreate)
  [[ -n $image ]] && args+=(--devcontainer-image "$image")
  # NOTE: Refresh only our registry tags; a locally built image has no corresponding registry
  # tag to pull.
  if [[ $image == ${DP_IMAGE}:* ]]; then
    local provider=$(_dp_ws_field "$id" .provider.name)
    print "⇣ $image"
    _dp_pull "$provider" "${image##*:}"
  fi
  print "↻ $id${image:+ ($image)}"
  local _t_up=$EPOCHREALTIME
  if ! devpod up "${args[@]}"; then
    (( _ms = (EPOCHREALTIME - _t_up) * 1000 ))
    _dp_log up $_ms 1 "id=$id" mode=recreate
    return 1
  fi
  (( _ms = (EPOCHREALTIME - _t_up) * 1000 ))
  _dp_log up $_ms 0 "id=$id" mode=recreate
  # NOTE: Restore secrets after recreate replaces the container home.
  _dp_restore_secrets "$id"
  local -i rc=$?
  (( _ms = (EPOCHREALTIME - _t0) * 1000 ))
  _dp_log recreate $_ms $(( rc == 0 ? 0 : 1 )) "id=$id" "rc=$rc"
  return $rc
}

source "${${(%):-%x}:A:h:h:h}/devpod/secret-policy.zsh" || return 1

_dp_pi_program() {
  REPLY=${DOTFILES_DIR:-$HOME/.dotfiles}/private/devpod/pi-ws/provision
  [[ -x $REPLY ]] || { print -u2 "pi-ws: missing $REPLY (private submodule)"; return 1; }
}

_dp_put_pi_ws() {
  emulate -L zsh
  local REPLY
  _dp_pi_program && "$REPLY" "$1" --apply
}

_dp_auto_check() {
  emulate -L zsh
  local -a reply
  local REPLY
  _dp_auto_names || return 1
  if (( ${reply[(Ie)pi-ws]} )); then
    _dp_pi_program || return 1
    [[ $2 == new ]] || "$REPLY" "$1" --check || return $?
  fi
  if (( ${reply[(Ie)gitlab]} )) && [[ $DPGL_ITEM == gitlab-token ]]; then
    local pin=${DOTFILES_DIR:-$HOME/.dotfiles}/private/devpod/gitlab_known_hosts
    ssh-keygen -lf "$pin" >/dev/null || { print -u2 "gitlab: missing or invalid $pin"; return 1; }
  fi
  return 0
}

_dp_restore_secrets() {
  emulate -L zsh
  local -a reply
  _dp_auto_names || return 1
  (( $#reply )) || return 0
  _dp_secrets "$1" "${reply[@]}"
}

: ${DP_ENV_DEST:='$HOME/.config/dp/work.env'}
: ${DP_ENV_SRC:=$HOME/.dotfiles/.env}

# Use a 0600 `work.env` read by `.zshrc` with allowlisted exports. Avoid `--workspace-env-file`:
# the earlier implementation exposed values in `/etc/envfile.json` and inherited environment.
_dp_put_workenv() {
  emulate -L zsh
  local id=$1
  if [[ ! -r $DP_ENV_SRC ]]; then
    print -u2 "env: $DP_ENV_SRC не читается — нечего доставлять"
    return 1
  fi
  if _dp_put_file "$id" "$DP_ENV_DEST" < $DP_ENV_SRC; then
    print "env: переменные доставлены в $id"
  else
    print -u2 "env: файл не доставлен в $id"
    return 1
  fi
}

_dp_vault_token() {
  emulate -L zsh
  unsetopt xtrace allexport
  local id=$1 item=$2 deliver=$3 target=$4 token
  token=$(rbw get "$item" </dev/null 2>/dev/null) || {
    print -u2 "dp: cannot read $item from Bitwarden"
    return 1
  }
  if [[ -z $token || $token == *[[:space:]]* ]]; then
    print -u2 "dp: $item must be a non-empty token without whitespace"
    return 1
  fi
  print -r -- "$token" | "$deliver" "$id" "$target" || return 1
  print "dp: $item delivered to $id"
}

_dp_put_knowledge() {
  _dp_vault_token "$1" knowledge-platform-token _dp_put_file '$HOME/.config/knowledge-platform/token'
}

_dp_put_itsaplan() {
  local script
  script=$(< "${DOTFILES_DIR:-$HOME/.dotfiles}/tools/devpod/enable-itsaplan.sh") || return 1
  _dp_vault_token "$1" plan-token _dp_exec "sh -c ${(qq)script}" || return 1
  print "itsaplan: Pi MCP enabled in $1"
}

# NOTE: An optional pinned entry enables unattended key delivery.
_dp_put_age() {
  emulate -L zsh
  if [[ -n $DPKEY_AUTO_ITEM ]]; then
    dpkey "$1" "$DPKEY_AUTO_ITEM"
  elif [[ -n $DP_JOB ]]; then
    # NOTE: Detached jobs cannot prompt; return 2 for manual follow-up, not failure.
    print -u2 "age key needs a choice — dp secrets $1 age (or set DPKEY_AUTO_ITEM)"
    return 2
  else
    dpkey "$1"
  fi
}

# Render secret state from the cached probe; reload after delivery.
_dp_secret_rows() {
  emulate -L zsh
  local id=$1 sec= e name descr pos mark colour
  [[ -r $DP_SNAPSHOT ]] && \
    sec=$(awk -F'\t' -v i="$id" '$1==i{print $11; exit}' "$DP_SNAPSHOT" 2>/dev/null)
  for e in $DP_SECRETS; do
    name=${${(s:|:)e}[1]}; descr=${${(s:|:)e}[2]}; pos=${${(s:|:)e}[4]}
    case ${sec[$pos]} in
      1) mark='✓ present';  colour=$_DP_GREEN ;;
      0) mark='✗ missing';  colour=$_DP_YELLOW ;;
      *) mark='· unknown';  colour=$_DP_MUTED ;;
    esac
    printf '%-8s %s%-15s%s %s%s%s\n' \
      "$name" "$colour" "$mark" "$_DP_OFF" "$_DP_MUTED" "$descr" "$_DP_OFF"
  done
}

# Execute delivery in the picker with an interactive tty, then re-probe and reload.
_dp_secret_pick() {
  emulate -L zsh
  local id=$1
  [[ -n $id ]] || return 1
  (( $+commands[fzf] )) || {
    print -u2 "secrets: fzf not found — name them: dp secrets $id ${DP_SECRETS%%\|*}"
    return 1
  }
  local dot=${DOTFILES_DIR:-$HOME/.dotfiles}
  local k=$_DP_BLUE a="${_DP_FAINT}${_DP_MUTED}" o=$_DP_OFF
  _dp_secret_rows "$id" | fzf --ansi --nth=1 --accept-nth=1 --multi \
    --prompt='secrets> ' \
    --header="what to deliver to $id" \
    --footer="${k}Enter${o} ${a}deliver${o}   ${k}Tab${o} ${a}mark several${o}   ${k}Esc${o} ${a}done${o}" \
    --footer-border=top \
    --bind="enter:execute($dot/tools/devpod/put-secret.zsh $id {+1})+reload($dot/tools/devpod/secret-rows.zsh $id)" \
    > /dev/null
  # NOTE: Esc closes the delivery UI; it does not undo completed delivery.
  return 0
}

_dp_secrets() {
  emulate -L zsh
  local id=$1
  if [[ -n $id ]]; then shift; else id=$(_dp_pick) || return 1; fi
  [[ -z $id ]] && return 1
  _dp_ensure_running "$id" || return 1
  local -a want=("$@")
  # With no explicit names, the picker owns delivery and refresh.
  (( $#want )) || { _dp_secret_pick "$id"; return $? }

  # NOTE: Announce each delivery before its remote call.
  local rc=0 name entry fn descr
  local -i frc
  print -r -- "${_DP_MUTED}secrets → $id${_DP_OFF}"
  for name in $want; do
    entry=$(_dp_secret_entry "$name") || {
      print -u2 "secrets: «$name» is not in the list (dp secrets $id shows them)"
      rc=1; continue
    }
    descr=${${(s:|:)entry}[2]}; fn=${${(s:|:)entry}[3]}
    print -r -- "${_DP_MUTED}  · ${descr}…${_DP_OFF}"
    local t0=$EPOCHREALTIME
    local -i ms
    $fn "$id"
    frc=$?
    (( ms = (EPOCHREALTIME - t0) * 1000 ))
    _dp_log secret $ms $frc "id=$id" "name=$name"
    # NOTE: 2 means "this one needs a person", not "this one broke" — it must
    # not be flattened into 1, and a real failure must not be downgraded by a 2
    # that came after it.
    if (( frc == 0 )); then
      # A hand-delivered secret settles the "partial" a detached recreate left
      # behind: the row would otherwise keep warning about something already
      # done, until the next job happened to overwrite it.
      local _st=$DP_CACHE_DIR/jobs/$id.status
      [[ -r $_st && $(< $_st) == *partial* ]] && rm -f -- $_st
      continue
    fi
    (( frc == 2 && rc == 0 )) && { rc=2; continue }
    (( frc != 2 )) && rc=1
  done
  return $rc
}

# Batch live checks in one remote call.
: ${_DP_PROBE:='f=.devcontainer/devcontainer.json
if [ -f "$f" ]; then grep -q remoteUser "$f" && dc=own || dc=root; else dc=none; fi
d=$(cd /workspaces/* 2>/dev/null && git status --porcelain 2>/dev/null | wc -l)
dh=$(git -C "$HOME/dotfiles" rev-parse --short HEAD 2>/dev/null)
dd=$(git -C "$HOME/dotfiles" status --porcelain 2>/dev/null | wc -l)
echo "$dc ${d:-0} ${dh:--} ${dd:-0}"'}

_dp_doctor() {
  emulate -L zsh
  setopt local_options extended_glob
  local only=$1
  # Use a fresh snapshot for live diagnostics.
  _dp_snapshot_refresh || return 1

  local line id state image profile
  # NOTE: Declare locals outside the loop; repeated `local` can print an existing value in zsh.
  local answer dc dirty dhead ddirty name entry pos flags
  local -a reply
  _dp_auto_names || return 1
  local -i findings=0
  local -a c
  while IFS= read -r line; do
    c=(${(ps:\t:)line})
    id=$c[1]; state=$c[2]; image=$c[6]; profile=$c[9]
    [[ -n $only && $id != $only ]] && continue
    # 1. the image the container actually runs, against the one we asked for
    case $image in
      ${DP_IMAGE}:*)
        if [[ $profile != - && $image != ${DP_IMAGE}:$profile ]]; then
          print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: running ${image##*:}, created as $profile"
          (( findings++ ))
        fi ;;
      vsc-*|*devpod-*)
        # NOTE: Features can build a derived image even with an explicit base override.
        print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: image built on top of ours (features in the repository's devcontainer.json)"
        (( findings++ )) ;;
      [0-9a-f](#c12))
        print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: untagged image ($image) — the registry has moved on"
        (( findings++ )) ;;
      -) ;;
      *)
        print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: foreign image ($image)"
        (( findings++ )) ;;
    esac

    # Everything else lives inside the container, so it can only be asked of a
    # running one — a stopped workspace gets the image verdict and nothing more.
    [[ $state == running ]] || continue
    # NOTE: </dev/null is not decoration. ssh reads stdin, and stdin here IS
    # the snapshot the loop is reading — without this it swallowed the remaining
    # rows and the doctor silently checked only the first workspace.
    answer=$(_dp_exec "$id" "$_DP_PROBE" < /dev/null 2>/dev/null | tr -d '\r')
    [[ -z $answer ]] && { print -r -- "${_DP_MUTED}·${_DP_OFF} $id: container did not answer"; continue }
    read -r dc dirty dhead ddirty <<< "$answer"

    # Check repository `remoteUser` because it can change the login user.
    [[ $dc == root ]] && {
      print -r -- "${_DP_RED}✗${_DP_OFF} $id: own devcontainer.json without remoteUser — login will land as root"
      (( findings++ ))
    }
    flags=$c[11]
    for name in "${reply[@]}"; do
      entry=$(_dp_secret_entry "$name"); pos=${entry##*|}
      if [[ ${flags[$pos]} == 0 ]]; then
        print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: missing $name — dp secrets $id $name"
        (( findings++ ))
      elif [[ ${flags[$pos]} != 1 ]]; then
        print -r -- "${_DP_MUTED}·${_DP_OFF} $id: $name not verified"
        (( findings++ ))
      fi
    done
    # 4. work a recreate would take with it
    (( dirty )) && print -r -- "${_DP_MUTED}·${_DP_OFF} $id: $dirty uncommitted files"
    # Entry scripts run from the workspace clone; compare against the caller's checkout, not the
    # workspace's possibly stale origin refs.
    local -i behind
    if [[ $dhead == - || -z $dhead ]]; then
      print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: no dotfiles clone in the container"
      (( findings++ ))
    elif ! git -C "$DOTFILES_DIR" cat-file -e "${dhead}^{commit}" 2>/dev/null; then
      print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: dotfiles clone at $dhead, a commit this repository does not have"
      (( findings++ ))
    else
      behind=$(git -C "$DOTFILES_DIR" rev-list --count "${dhead}..HEAD" 2>/dev/null)
      (( behind )) && {
        print -r -- "${_DP_YELLOW}⚠${_DP_OFF} $id: dotfiles clone $behind commits behind — pull the repo, then run upd in the container"
        (( findings++ ))
      }
    fi
    (( ddirty )) && print -r -- "${_DP_MUTED}·${_DP_OFF} $id: $ddirty uncommitted files in the dotfiles clone"
  done < "$DP_SNAPSHOT"
  (( findings == 0 )) && print -r -- "${_DP_GREEN}✓${_DP_OFF} no discrepancies"
  return 0
}

# Report leftovers, not cleanup actions.
_dp_gc() {
  emulate -L zsh
  local -A live_uid live_id hosts
  local id uid prov host
  while IFS=$'\t' read -r id uid prov host; do
    # NOTE: same dash-is-local rule as in _dp_state — see the note there.
    [[ $host == - ]] && host=
    live_uid[$uid]=1; live_id[$id]=1; hosts[${host:-LOCAL}]=1
  done < <(_dp_meta)

  local h dir cid lbl
  local -a dirs conts
  for h in ${(k)hosts}; do
    print -r -- "${_DP_MUTED}host ${h/LOCAL/local docker}${_DP_OFF}"
    if [[ $h == LOCAL ]]; then
      conts=(${(f)"$(docker ps -a --filter label=dev.containers.id \
        --format '{{.ID}} {{.Label "dev.containers.id"}}' 2>/dev/null)"})
      dirs=()
    else
      dirs=(${(f)"$(ssh -o BatchMode=yes -o ConnectTimeout=5 -T "$h" \
        'ls -1 ~/.devpod/agent/contexts/*/workspaces/ 2>/dev/null' 2>/dev/null)"})
      conts=(${(f)"$(ssh -o BatchMode=yes -o ConnectTimeout=5 -T "$h" \
        'docker ps -a --format "{{.ID}} {{.Label \"dev.containers.id\"}}"' 2>/dev/null)"})
    fi
    local -i orphan=0
    for dir in $dirs; do
      [[ -z $dir || -n ${live_id[$dir]} ]] && continue
      print -r -- "  directory  $dir"
      (( orphan++ ))
    done
    for lbl in $conts; do
      cid=${lbl%% *}
      lbl=${lbl#* }
      # NOTE: Ignore unlabeled containers; they may belong to another user.
      [[ $lbl == $cid ]] && lbl=
      [[ -z $lbl || -n ${live_uid[$lbl]} ]] && continue
      print -r -- "  container  $cid  (label $lbl)"
      (( orphan++ ))
    done
    (( orphan == 0 )) && print -r -- "  ${_DP_GREEN}clean${_DP_OFF}"
  done
  # NOTE: List only; never delete from this scan.
  return 0
}

# Combine current and rolled logs for statistics.
_dp_stats() {
  emulate -L zsh
  local -a files=( $DP_LOG(N) $DP_LOG.1(N) )
  (( $#files )) || { print -u2 "dp stats: nothing logged yet ($DP_LOG)"; return 1 }
  awk -f ${DOTFILES_DIR:-$HOME/.dotfiles}/tools/devpod/stats.awk $files
  print -r -- ""
  print -r -- "${_DP_FAINT}${_DP_MUTED}${DP_LOG}${_DP_OFF}"
}

dp() {
  emulate -L zsh
  local verb=$1
  (( $# )) && shift
  case $verb in
    in)       ds "$@" ;;
    ls)       _dp_rows ;;
    new)      _dp_new "$@" ;;
    up)       local id r im prof prov
              for id in "$@"; do
                r=$(_dp_ws_field "$id" '.source.gitRepository // .source.localFolder') \
                  || { print -u2 "dp up: no workspace «$id» (dp new $id)"; continue }
                [[ -z $r ]] && { print -u2 "dp up: «$id» records no source"; continue }
                im=$(_dp_ws_field "$id" .devContainerImage)
                prof=core; [[ $im == *:* ]] && prof=${im##*:}
                prov=$(_dp_ws_field "$id" .provider.name)
                _dp_pull "${prov:-$DP_PROVIDER}" "$prof"
                _dp_up_one "$id" "$r" "$prof" "${prov:-$DP_PROVIDER}"
              done ;;
    recreate) local i rc=0 result
              for i in "$@"; do
                _dp_recreate "$i" && continue
                result=$?
                if (( rc == 0 || (rc == 2 && result != 2) )); then rc=$result; fi
              done
              return $rc ;;
    stop)     _dp_stop "$@" ;;
    rm)       devpod delete "$@" ;;
    secrets)  _dp_secrets "$@" ;;
    doctor)   _dp_doctor "$@" ;;
    gc)       _dp_gc "$@" ;;
    stats)    _dp_stats "$@" ;;
    tmux)     case $1 in
                on|off|exit) _dp_tmux_set "$1" ;;
                '') _dp_tmux_cycle ;;
                *) print -u2 "dp tmux: on, off, exit — or nothing to cycle"; return 1 ;;
              esac
              print -r -- "tmux landing: $(_dp_tmux_mode)" ;;
    log)      local -a f=( $DP_LOG(N) ); (( $#f )) && tail -n ${1:-20} $DP_LOG \
                || print -u2 "dp log: nothing logged yet ($DP_LOG)" ;;
    ''|pick)
      local out
      out=$(_dp_pick_action) || return 1
      # NOTE: Use quoted `(@f)` splitting to preserve an empty first query line and keep the key
      # in its slot.
      local -a lines=("${(@f)out}")
      local query=$lines[1] key=$lines[2]
      local -a ids=(${lines[3,-1]})
      ids=(${ids:#})
      local i e
      case $key in
        ctrl-n) _dp_new "${query// /}" ;;
        ctrl-s) for i in $ids; do _dp_secrets "$i"; done ;;
        *)      (( $#ids )) && ds "$ids[1]" ;;
      esac ;;
    -h|--help|help)
      print -r -- 'dp                 list, then a key decides'
      print -r -- 'dp in [id]         enter the container'
      print -r -- 'dp new <name>      new instance: pick a repository or paste a URL'
      print -r -- 'dp up <id...>      bring an existing workspace up again'
      print -r -- 'dp recreate <id>   rebuild the container and restore its secrets'
      print -r -- 'dp stop|rm <id>    stop, delete'
      print -r -- 'dp secrets [id]    deliver secrets, picking which'
      print -r -- '                   automatic selection: tools/devpod/auto-secrets'
      print -r -- 'dp doctor [id]     drift: image, remoteUser, secrets, git'
      print -r -- 'dp gc              orphaned directories and containers on the hosts'
      print -r -- 'dp tmux [on|off|exit]  land in the container'\''s tmux; exit also closes the tab'
      print -r -- 'dp stats           how long each call takes, p50/p95, failures'
      print -r -- 'dp log [n]         the last n raw events (default 20)' ;;
    *) print -u2 "dp: unknown verb «$verb» (dp --help)"; return 1 ;;
  esac
}

# ── warm the snapshot when a shell opens ──────────────────────────────────────
# Warm a missing/stale snapshot in the background on interactive startup; `DP_WARM_AFTER=0`
# disables it.
: ${DP_WARM_AFTER:=120}
if [[ -o interactive ]] && (( DP_WARM_AFTER > 0 )); then
  typeset -ga _dp_stale=( $DP_SNAPSHOT(N.ms+$DP_WARM_AFTER) )
  if [[ ! -s $DP_SNAPSHOT ]] || (( $#_dp_stale )); then
    # NOTE: Claim the refresh with atomic `mkdir`; concurrent shells see the same stale
    # snapshot. Sweep abandoned locks after five minutes.
    if _dp_cache_dir; then
      rmdir -- $DP_CACHE_DIR/warm.lock(N.mm+5) 2>/dev/null
      if mkdir -- $DP_CACHE_DIR/warm.lock 2>/dev/null; then
        () {
          setopt local_options no_monitor
          { _dp_snapshot_refresh; rmdir -- $DP_CACHE_DIR/warm.lock } >/dev/null 2>&1 &!
        }
      fi
    fi
  fi
  unset _dp_stale
fi
