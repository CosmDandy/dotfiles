# Dotfiles

[![Open in GitHub Codespaces][codespaces]](https://codespaces.new/CosmDandy/dotfiles)

[![build][build]](https://github.com/CosmDandy/dotfiles/actions/workflows/test-install.yml) [![scorecard][scorecard]](https://scorecard.dev/viewer/?uri=github.com/CosmDandy/dotfiles) [![SLSA][SLSA]](https://slsa.dev) [![nix][nix]](https://nixos.org) [![license][license]](LICENSE)

## Установка

### macOS

На уже настроенном Mac сначала сверь `brew leaves` и `brew list --cask` со списком своего хоста: уже при первой установке Homebrew удаляет неописанные пакеты. Для Happ нужен App Store с доступом к приложению. Если Claude не установился до настройки туннеля Happ, включи туннель и повтори `upd install`.

Если при первом `git clone` macOS предложит установить Command Line Tools, дождись окончания и повтори команду клонирования. В Terminal (zsh) укажи ключ GitHub с доступом к приватному сабмодулю:

```zsh
read -r 'key_path?Полный путь к SSH-ключу: '
export GIT_SSH_COMMAND="ssh -o IdentitiesOnly=yes -i ${(q)key_path}"
git clone git@github.com:CosmDandy/dotfiles.git ~/.dotfiles &&
  cd ~/.dotfiles && ./install.sh --host macbook-cosmdandy
```

На Mac mini с Apple Silicon и пользователем `cosmdandy` замени аргумент на `--host macmini-codekvt`. Его приложения перечислены отдельно в `nix/hosts/macmini-codekvt.nix`. Интерактивные подсказки для дисплея и клавиатуры MacBook на mini не запускаются.

Если на mini уже применялся `macmini-cosmdandy`, после обновления клона один раз примени новое имя явно: `sudo darwin-rebuild switch --no-update-lock-file --flake ~/.dotfiles/nix#macmini-codekvt`. Затем снова используй `upd`.

`--host` выбирает конфигурацию при первой установке. Для другого Mac сначала добавь в Git его собственный файл `nix/hosts/<имя>.nix`. После установки `upd` выбирает хост по `LocalHostName`; неизвестное имя останавливает обновление.

На обоих Mac конфигурация включает SSH для основного пользователя. Для управления экраном отдельно включи **Системные настройки → Основные → Общий доступ → Удалённое управление** на каждом Mac. Выбери «Только эти пользователи», добавь основной аккаунт и разреши «Наблюдать» и «Управлять». Проверь с другого Mac, что можешь переместить окно; один лишь видимый экран не подтверждает право управления.

### Ubuntu

Устанавливается пользовательское окружение через Home Manager, а не сама Ubuntu. Docker и DevPod не нужны.

Войди как `cosmdandy`, `cluster` или `vscode`: для этих пользователей есть профили Home Manager. Нужен SSH-доступ к GitHub и приватному сабмодулю.

```sh
sudo apt update && sudo apt install -y zsh git xz-utils curl &&
  git clone git@github.com:CosmDandy/dotfiles.git ~/dotfiles &&
  cd ~/dotfiles && ./install.sh
```

[codespaces]: https://github.com/codespaces/badge.svg
[build]: https://img.shields.io/github/actions/workflow/status/CosmDandy/dotfiles/test-install.yml?branch=main&style=flat&label=build&labelColor=21262d&logo=githubactions&logoColor=8b949e
[scorecard]: https://img.shields.io/ossf-scorecard/github.com/CosmDandy/dotfiles?style=flat&label=scorecard&labelColor=21262d
[SLSA]: https://img.shields.io/badge/SLSA-3-7828dc?style=flat&labelColor=21262d&logo=data%3Aimage%2Fpng%3Bbase64%2CiVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAMAAAAolt3jAAAABGdBTUEAALGPC%2FxhBQAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAABMlBMVEXvMQDvMADwMQDwMADwMADvMADvMADwMADwMQDvMQDvMQDwMADwMADvMADwMADwMADwMQDvMQDvMQDwMQDvMQDwMQDwMADwMADwMQDwMADwMADvMADvMQDvMQDwMADwMQDwMADvMQDwMADwMQDwMADwMADwMADwMADwMADwMADvMQDvMQDwMADwMQDwMADvMQDvMQDwMADvMQDvMQDwMADwMQDwMQDwMQDvMQDwMADvMADwMADwMQDvMQDwMADwMQDwMQDwMQDwMQDvMQDvMQDvMADwMADvMADvMADvMADwMQDwMQDvMADvMQDvMQDvMADvMADvMQDwMQDvMQDvMADvMADvMADvMQDwMQDvMQDvMQDvMADvMADwMADvMQDvMQDvMQDvMADwMADwMQDwMAAAAAA%2FHoSwAAAAY3RSTlMpsvneQlQrU%2FLQSWzvM5DzmzeF9Pi%2BN6vvrk9HuP3asTaPgkVFmO3rUrMjqvL6d0LLTVjI%2FPuMQNSGOWa%2F6YU8zNuDLihJ0e6aMGzl8s2IT7b6lIFkRj1mtvQ0eJW95rG0%2BSid59x%2FAAAAAWJLR0Rltd2InwAAAAlwSFlzAAAOwwAADsMBx2%2BoZAAAAAd0SU1FB%2BYHGg0tGLrTaD4AAACqSURBVAjXY2BgZEqGAGYWVjYGdg4oj5OLm4eRgZcvBcThFxAUEk4WYRAVE09OlpCUkpaRTU6WY0iWV1BUUlZRVQMqUddgSE7W1NLS1gFp0NXTB3KTDQyNjE2Sk03NzC1A3GR1SytrG1s7e4dkBogtjk7OLq5uyTCuu4enl3cyhOvj66fvHxAIEmYICg4JDQuPiAQrEmGIio6JjZOFOjSegSHBBMpOToxPAgCJfDZC%2Fm2KHgAAACV0RVh0ZGF0ZTpjcmVhdGUAMjAyMi0wNy0yNlQxMzo0NToyNCswMDowMC8AywoAAAAldEVYdGRhdGU6bW9kaWZ5ADIwMjItMDctMjZUMTM6NDU6MjQrMDA6MDBeXXO2AAAAGXRFWHRTb2Z0d2FyZQB3d3cuaW5rc2NhcGUub3Jnm%2B48GgAAAABJRU5ErkJggg%3D%3D
[nix]: https://img.shields.io/badge/nix-flake-00a8c8?style=flat&labelColor=21262d&logo=nixos&logoColor=8b949e
[license]: https://img.shields.io/github/license/CosmDandy/dotfiles?style=flat&label=license&labelColor=21262d&color=484f58&logo=opensourceinitiative&logoColor=8b949e
