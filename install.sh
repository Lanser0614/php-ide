#!/usr/bin/env bash
# Установка из репозитория или через gh api … | bash.
set -euo pipefail

command -v python3 >/dev/null || { echo "Нужен Python 3." >&2; exit 1; }
python3 -I - <<'PY'
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

PROFILE = "PHP Laravel developer"
REPO = "Lanser0614/php-ide"
CODE = os.environ.get("CODE_BIN", "code")
THEMES = {
    "workbench.colorTheme": "PHPStorm Islands Dark (PHP IDE)",
    "workbench.iconTheme": "a-file-icon-vscode",
}
ICONS = "atommaterial.a-file-icon-vscode"
KEYS = "k--kato.intellij-idea-keybindings"
IDE = "local.php-ide"
PHPACTOR_RELEASE = "https://github.com/phpactor/phpactor/releases/latest/download/phpactor.phar"


def run(*args, capture=False):
    result = subprocess.run(args, check=True, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE if capture else None, text=True)
    return result.stdout


def user_dir():
    custom = os.environ.get("CODE_USER_DATA_DIR")
    if custom:
        return Path(custom).expanduser().resolve() / "User"
    if sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    elif sys.platform.startswith("linux"):
        base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    else:
        raise SystemExit("Для нестандартного расположения укажите CODE_USER_DATA_DIR.")
    title = run(CODE, "--help", capture=True).splitlines()[0]
    product = "Code - OSS" if "Code - OSS" in title else "Code"
    if "Insiders" in title:
        product = "Code - Insiders"
    return base / product / "User"


def profile_settings(user):
    storage = user / "globalStorage/storage.json"
    if not storage.is_file():
        return None
    # Читаем только список профилей. Никаких изменений в реестре VS Code.
    text = storage.read_text(encoding="utf-8-sig")
    match = re.search(r'"userDataProfiles"\s*:\s*(?=\[)', text)
    if not match:
        return None
    profiles, _ = json.JSONDecoder().raw_decode(text, match.end())
    for profile in profiles:
        if profile.get("name") != PROFILE:
            continue
        location = profile["location"]
        if not re.fullmatch(r"[\w-]+", location) or profile.get("useDefaultFlags", {}).get("settings"):
            raise SystemExit("Нужен отдельный профиль с собственными настройками.")
        folder = user / "profiles" / location
        if folder.is_symlink() or (folder / "settings.json").is_symlink():
            raise SystemExit("Отказ от записи через символическую ссылку профиля.")
        return folder / "settings.json"
    return None


def apply_themes(original):
    # Маски сохраняют позиции для замены значений без перезаписи остального JSONC.
    string = r'"(?:\\.|[^"\\])*"'
    def mask(match):
        return match[1] or " " * len(match[0])
    clean = re.sub("(" + string + r")|//[^\r\n]*|/\*[\s\S]*?\*/", mask, original)
    clean = re.sub("(" + string + r")|,(?=\s*[}\]])", mask, clean)
    if not clean.strip():
        return original + "\n" + json.dumps(THEMES, indent=4, ensure_ascii=False) + "\n"
    if not isinstance(json.loads(clean), dict):
        raise SystemExit("Ожидался объект JSON в settings.json.")
    decoder = json.JSONDecoder()
    def skip(i):
        while i < len(clean) and clean[i].isspace():
            i += 1
        return i
    start = clean.index("{") + 1
    i = skip(start)
    pending = dict(THEMES)
    changes = []
    while clean[i] != "}":
        key, end = decoder.raw_decode(clean, i)
        value_at = skip(skip(end) + 1)
        value, end = decoder.raw_decode(clean, value_at)
        if key in THEMES:
            pending.pop(key, None)
            if value != THEMES[key]:
                changes.append((value_at, end, json.dumps(THEMES[key])))
        i = skip(end)
        if clean[i] == ",":
            i = skip(i + 1)
    for a, b, replacement in reversed(changes):
        original = original[:a] + replacement + original[b:]
    if pending:
        nl = "\r\n" if "\r\n" in original else "\n"
        fields = json.dumps(pending, indent=4)[1:-1].rstrip().replace("\n", nl)
        suffix = "," if clean[skip(start)] != "}" else ""
        original = original[:start] + fields + suffix + nl + original[start:]
    return original


def configure(path):
    before = path.read_bytes() if path.exists() else b""
    original = before.decode("utf-8-sig")
    updated = apply_themes(original)
    if original == updated:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            staged = Path(tmp.name)
            if before.startswith(b"\xef\xbb\xbf"):
                tmp.write(b"\xef\xbb\xbf")
            tmp.write(updated.encode())
        if (path.read_bytes() if path.exists() else b"") != before:
            raise SystemExit("Настройки изменились во время установки. Повторите запуск.")
        os.replace(staged, path)
    finally:
        if 'staged' in locals() and staged.exists():
            staged.unlink()


def verify(path, identifier, version, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise SystemExit("Не совпала контрольная сумма " + path.name)
    with zipfile.ZipFile(path) as z:
        data = json.loads(z.read("extension/package.json"))
        if (data["publisher"] + "." + data["name"]).lower() != identifier or data["version"] != version:
            raise SystemExit("Неожиданное расширение или версия в " + path.name)


def _extension_loaded(name):
    php = shutil.which("php")
    if not php:
        return False
    proc = subprocess.run([php, "-m"], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return any(line.strip().lower() == name for line in proc.stdout.splitlines())


def install_lsp():
    """Ставит phpactor (phar) и laravel/lsp (composer global) — LSP-серверы автодополнения."""
    php = shutil.which("php")
    if not php:
        print("PHP не найден — пропускаю phpactor/laravel-lsp (останется встроенное автодополнение).", flush=True)
        return

    home = Path.home()
    phpactor_dir = home / ".local" / "opt" / "phpactor"
    phpactor_bin = home / ".local" / "bin" / "phpactor"
    if not phpactor_bin.exists():
        phpactor_dir.mkdir(parents=True, exist_ok=True)
        phpactor_bin.parent.mkdir(parents=True, exist_ok=True)
        run("curl", "--compressed", "--proto", "=https", "--proto-redir", "=https",
            "--connect-timeout", "15", "--max-time", "300", "--retry", "2", "-fsSL",
            PHPACTOR_RELEASE, "-o", str(phpactor_dir / "phpactor.phar"))
        if _extension_loaded("iconv"):
            wrapper = '#!/bin/sh\nexec php "$HOME/.local/opt/phpactor/phpactor.phar" "$@"\n'
        else:
            conf = home / ".config" / "php-ide" / "conf.d"
            conf.mkdir(parents=True, exist_ok=True)
            (conf / "iconv.ini").write_text("extension=iconv.so\n")
            wrapper = ('#!/bin/sh\n'
                       'PHP_INI_SCAN_DIR="${PHP_INI_SCAN_DIR:-/etc/php/conf.d}:$HOME/.config/php-ide/conf.d"\n'
                       'export PHP_INI_SCAN_DIR\n'
                       'exec php "$HOME/.local/opt/phpactor/phpactor.phar" "$@"\n')
        phpactor_bin.write_text(wrapper)
        phpactor_bin.chmod(0o755)
    print("phpactor " + run(str(phpactor_bin), "--version", capture=True).splitlines()[0], flush=True)

    composer = shutil.which("composer")
    if not composer:
        print("Composer не найден — пропускаю laravel-lsp.", flush=True)
        return
    try:
        run("composer", "global", "require", "laravel/lsp", "--no-interaction")
        print("laravel-lsp установлен через composer global.", flush=True)
    except subprocess.CalledProcessError as error:
        print("Не удалось установить laravel-lsp: " + str(error), flush=True)


def main():
    for program in (CODE, "gh", "curl"):
        if not shutil.which(program):
            raise SystemExit("Команда не найдена: " + program)
    user = user_dir()
    cli = [CODE]
    if os.environ.get("CODE_USER_DATA_DIR"):
        cli += ["--user-data-dir", str(user.parent)]
    cli += ["--profile", PROFILE]
    version = run(CODE, "--version", capture=True).splitlines()[0]
    editor = tuple(map(int, version.split(".")[:2]))
    if editor < (1, 95):
        raise SystemExit("Для Atom Material Icons 2.0.1 нужен VS Code 1.95 или новее.")

    print("Проверяю последний релиз " + REPO, flush=True)
    release = json.loads(run("gh", "release", "view", "-R", REPO, "--json", "tagName,assets", capture=True))
    tag = release["tagName"]
    asset = next((a for a in release["assets"] if a["name"] == "php-ide.vsix"), None)
    if not asset or not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise SystemExit("Не нашёл стабильный релиз с файлом php-ide.vsix.")
    digest = asset.get("digest") or ""
    if not re.fullmatch("sha256:[0-9a-f]{64}", digest):
        raise SystemExit("GitHub не вернул SHA-256 релиза. Проверьте версию gh.")

    settings = profile_settings(user)
    if not settings:
        print("Создаю профиль " + PROFILE, flush=True)
        run(*cli, "--new-window")
        for _ in range(60):
            time.sleep(0.5)
            settings = profile_settings(user)
            if settings:
                break
    if not settings:
        raise SystemExit("Профиль не найден. Проверьте CODE_BIN и CODE_USER_DATA_DIR.")
    if settings.exists():
        apply_themes(settings.read_bytes().decode("utf-8-sig"))

    def installed():
        lines = run(*cli, "--list-extensions", "--show-versions", capture=True).splitlines()
        return dict(line.lower().rsplit("@", 1) for line in lines if "@" in line)

    have = installed()
    required = {IDE: tag[1:], ICONS: "2.0.1", KEYS: "1.7.8" if editor >= (1, 138) else None}
    with tempfile.TemporaryDirectory(prefix="php-ide-") as folder:
        paths = []
        for name, wanted in required.items():
            if name in have and (wanted is None or have[name] == wanted):
                continue
            print("Подготовка " + name, flush=True)
            if name == IDE:
                vsix = Path(folder) / "php-ide.vsix"
                run("gh", "release", "download", tag, "-R", REPO, "-p", vsix.name, "-D", folder)
                verify(vsix, name, wanted, digest[7:])
            elif name == ICONS:
                vsix = Path(folder) / "icons.vsix"
                run("curl", "--compressed", "--proto", "=https", "--proto-redir", "=https",
                    "--connect-timeout", "15", "--max-time", "180", "--retry", "2", "-fsSL",
                    "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/AtomMaterial/"
                    "vsextensions/a-file-icon-vscode/2.0.1/vspackage", "-o", str(vsix))
                verify(vsix, name, wanted, "e7a000e1850f16d1e1cbf65d8c40231096834ef187c57fa68f2f82f159cf8bbd")
            elif wanted:
                vsix = Path(folder) / "intellij-idea-keybindings-1.7.8.vsix"
                run("gh", "release", "download", "v1.7.8", "-R", "kasecato/vscode-intellij-idea-keybindings",
                    "-p", vsix.name, "-D", folder)
                verify(vsix, name, wanted, "b5d779545eb4f755c4ebdf6f362fbe5120441fd5298627f14235165fea1c6cc1")
            else:
                # Старым редакторам нужна совместимая версия из их каталога.
                paths.append(name)
                continue
            paths.append(str(vsix))
        for extension in paths:
            run(*cli, "--install-extension", extension, "--force")

    actual = installed()
    for name, wanted in required.items():
        if name not in actual or (wanted and actual[name] != wanted):
            raise SystemExit("Не установлено: " + name)
        print(name + "@" + actual[name])
    if os.environ.get("INSTALL_LSP") == "1":
        install_lsp()
    configure(settings)
    print("Профиль готов. В открытом окне выполните Developer: Reload Window.")
    print("Если темы/команды не появились: Extensions -> Installed -> включите «PHP IDE (прототип)» (Enable), затем Reload Window.")
    print('Открыть проект: ' + CODE + ' --profile "' + PROFILE + '" .')


try:
    main()
except subprocess.CalledProcessError as error:
    raise SystemExit("Ошибка команды " + str(error.cmd[0]) + ". Проверьте вывод выше.")
except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
    raise SystemExit("Ошибка установки: " + str(error))
PY
