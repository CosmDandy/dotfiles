#!/usr/bin/env zsh

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLATFORM_DIR="$(dirname "$SCRIPT_DIR")"
source "$PLATFORM_DIR/common.sh"

# NOTE: the whole script is interactive (open url/app, "press Enter") — headless, every
# open fails with an RBS launch error. Run it by hand in a GUI session.
if [[ ! -t 0 ]]; then
    print_section "Skipping interactive app setup (no tty) — запусти platform/macos/install-extra.sh вручную"
    exit 0
fi

# Distribution sources live in the private submodule, because this repository is public.
# NOTE: sourced rather than run as a separate process — it needs print_section, confirm and
# setup_app from common.sh. The file only DECLARES functions; they are called below.
EXTRA_SOURCES="$DOTFILES_ROOT/private/macos/extra-apps.sh"
if [[ -f "$EXTRA_SOURCES" ]]; then
    source "$EXTRA_SOURCES"
    extra_download_sources
else
    print_section "private/macos/extra-apps.sh не найден (сабмодуль не инициализирован) — источники пропущены"
fi

if [[ -d "$DOTFILES_ROOT/assets/wallpapers" ]]; then
    setup_app "System Settings" \
        "Wallpaper → Add Photo → Choose Folder → $DOTFILES_ROOT/assets/wallpapers" \
        "Select the folder’s shuffle tile → Show on all Spaces"
fi

setup_app "OrbStack" \
    "Start at login → on" \
    "Automatically download updates → on" \
    "Memory limit → max" \
    "CPU → max-1" \
    "Hide OrbStack volume from Finder & Desktop → on"

setup_app "Leader Key" \
    "Shortcut → F10" \
    "Theme → Breadcrumbs" \
    "Launch at login → on" \
    "Activation → Reset group selection" \
    "Show Leader Key in menubar → off" \
    "Force English keyboard layout → on"

# Logi Options+ is deliberately NOT in the casks list, and this is the only place it
# can be installed from.
# NOTE: its installer hangs forever when started without a GUI session. `brew bundle`
# runs inside `darwin-rebuild switch` activation — under sudo, no session — and the
# installer goes to sleep there and never returns: no CPU, no sockets, no files opened.
# It took the whole switch down twice (2026-09-11), once on install and once on
# uninstall, each time leaving brew and the filesystem disagreeing about whether the
# app exists. Started from a real session, as below, it installs normally.
# NOTE: brew is still the source of the archive — the version stays pinned to the cask
# and `brew fetch` alone never runs the installer.
install_logi_options() {
    [[ -d /Applications/logioptionsplus.app ]] && return 0

    print_section "Logi Options+ (установщик требует GUI-сессии)"
    if ! brew fetch --cask logi-options+; then
        echo "⊘ не удалось скачать logi-options+ — пропускаю"
        return 0
    fi

    local archive unpacked
    archive="$(brew --cache --cask logi-options+)"
    unpacked="$(mktemp -d)"
    if ! unzip -q -o "$archive" -d "$unpacked"; then
        echo "⊘ не удалось распаковать $archive — пропускаю"
        return 0
    fi

    open "$unpacked/logioptionsplus_installer.app"
    read "?Нажми Enter, когда установщик Logi Options+ закончит работу: "
    rm -rf "$unpacked"
}

install_logi_options

setup_app "logioptionsplus" \
    "Add MX Master via Bluetooth" \
    "ВОССТАНОВИТЬ НАСТРОЙКИ ИЗ РЕЗЕРВНОЙ КОПИИ"

setup_app "Things3" \
    "Счетчик на наклейке в Dock → Сегодня + Входящие" \
    "Группировать задачи в «Сегодня» по проектам → on" \
    "Things Cloud → Sync" \
    "Быстрый ввод: Command + F2" \
    "Быстрый ввод с: Command + F3" \
    "Показывать события из календаря в списках задач «Сегодня» и «Планы» → on"

setup_app "CleanShot X" \
    "Startup: Start at login → on" \
    "Menu bar: Show icon → off" \
    "Desktop icons: Hide while capturing → on" \
    "Copy file to clipboard: Screenshot → on" \
    "Auto-close: Enable → on" \
    "Retina: Scale Retina videos to 1x → on" \
    "Notifications: Do Not Disturb while recording → on" \
    "Recording area: Dim screen while recording → off" \
    "Max resolution: 1080p" \
    "Video FPS: 25" \
    "Freeze screen: Freeze screen when taking a screenshot → on" \
    "Automatically check for updates → off"

# NOTE: activation stays exactly here — the apps the tool patches are installed and
# configured by this point.
if typeset -f extra_activation > /dev/null; then
    extra_activation
fi

setup_app "Raycast" \
    "Import Data"

setup_app "Obsidian" \
    "Add my Knowledge Base"

setup_app "AeroSpace" \
    "Experimental Ul Settings  → on"

setup_app "Timing" \
    "Login to account"

setup_app "Ardia" \
    "Settings → General → Default browser → Set Ardia as Default"

setup_app "Visual Studio Code" \
    "Cmd + Shift + P → Shell Command: Install 'code' command in PATH"

"$DOTFILES_ROOT/tools/vscode/install_common.sh"

setup_app "Telegram" \
    "Login to My account" \
    "Login to Work account"

setup_app "Microsoft Teams" \
    "Login to account"

setup_app "UTM"

setup_app "Onyx"

setup_app "Final Cut Pro"

setup_app "Capture One"

setup_app "DevPod"

setup_app "Karabiner-Elements" \
    "Disable the built-in keyboard while this device is connected → on"

setup_app "Flux" \
    "Pick location"

# NOTE: the BetterDisplay plist is not kept in the repo (EDID, monitor serials, licence
# marker in a public repository). Settings are restored from the restic backup:
#   restic restore --target / --include "$HOME/Library/Preferences/pro.betterdisplay.BetterDisplay.plist" latest
# then restart BetterDisplay. Displays are bound by hardware UUID, so on a fresh macOS the
# display may need relinking.
# (Settings -> transfer settings of a disconnected display to a connected one).
setup_app "BetterDisplay" \
    "Restore plist из бэкапа (см. комментарий) ЛИБО вручную:" \
    "Mi Monitor -> HiDPI on, Full EDID match, 59.95Hz, 2560x1440" \
    "Built-in -> 1280x800" \
    "Groups Work/Home + Layout Protection + Brightness sync"

print_section "All apps configured!"
