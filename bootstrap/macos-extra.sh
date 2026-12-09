#!/usr/bin/env zsh

set -e

source "${0:A:h}/common.sh"

# Run in a GUI session with a terminal: setup opens apps and waits for input.
if [[ ! -t 0 ]]; then
    print_section "Skipping interactive app setup (no tty) — запусти bootstrap/macos-extra.sh вручную"
    exit 0
fi

if (( $# )); then
    host=$("$DOTFILES_ROOT/bootstrap/macos-host.sh" "$@")
else
    host=$(scutil --get LocalHostName)
fi

# Keep distribution sources private. Source their functions so they can use the installer helpers.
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

if [[ $host == macbook-cosmdandy ]]; then
    setup_app "Finder" \
        "Open ~/Desktop as a folder → View → Sort By → Date Added" \
        "Open ~/Downloads → View → Sort By → Date Added"
fi

setup_app "OrbStack" \
    "Automatically download updates → on"

setup_app "Leader Key" \
    "Shortcut → Option + F10" \
    "Theme → Breadcrumbs" \
    "Launch at login → on" \
    "Activation → Reset group selection" \
    "Show Leader Key in menubar → off" \
    "Force English keyboard layout → on"

# Keep Logi Options+ out of activation: install and uninstall can hang without a GUI session.
# Fetch the archive through Homebrew without running the installer, then open it here.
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

if [[ $host == macbook-cosmdandy ]]; then
    setup_app "Karabiner-Elements" \
        "Disable the built-in keyboard while this device is connected → on"
else
    setup_app "Karabiner-Elements"
fi

setup_app "Flux" \
    "Pick location"

# Keep the BetterDisplay plist private (device identifiers and licensing data).
# If a snapshot exists, restore it, then restart BetterDisplay:
#   restic restore --target / --include "$HOME/Library/Preferences/pro.betterdisplay.BetterDisplay.plist" latest
# If macOS assigns the display a new UUID, transfer settings from the disconnected display.
if [[ $host == macbook-cosmdandy ]]; then
    setup_app "BetterDisplay" \
        "Restore plist из бэкапа (см. комментарий) ЛИБО вручную:" \
        "Mi Monitor -> HiDPI on, Full EDID match, 59.95Hz, 2560x1440" \
        "Built-in -> 1280x800" \
        "Groups Work/Home + Layout Protection + Brightness sync"
else
    setup_app "BetterDisplay"
fi

print_section "All apps configured!"
