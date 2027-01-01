# PHP IDE (прототип)

Прототип PHP IDE для **Code OSS / VS Code**: создание классов по PSR-4, автодополнение через LSP и встроенный fallback-autocomplete.

## Что уже умеет

| Требование | Как реализовано |
| --- | --- |
| Подсветка синтаксиса PHP | Встроенная TextMate-грамматика Code OSS/VS Code + тема **PHPStorm Darcula (PHP IDE)** и семантическая подсветка (`src/semanticTokens.ts`) |
| Создание новых классов | Команда **«PHP: Новый класс»** (палитра команд или правый клик по папке в проводнике) |
| Автодополнение | LSP-клиенты для **phpactor** (общий PHP) и **laravel-lsp** (Laravel-специфика) + встроенный fallback, если phpactor не найден |

### Создание класса

- **Из проводника**: правый клик по папке → «PHP: Новый класс». Неймспейс выводится из пути папки по `autoload.psr-4` / `autoload-dev.psr-4` из `composer.json`.
- **Из палитры команд** (`Ctrl+Shift+P` → `PHP: Новый класс`): вводится FQCN, например `App\Models\Product`.
- Спрашивает модификатор (`class`, `final class`, `abstract class`, `readonly class`), `extends` и `implements` (опционально).
- Создаёт каталоги, файл с `declare(strict_types=1)`, `namespace`, телом класса, открывает его и ставит курсор внутрь.
- Выбирается самый специфичный (длинный) PSR-4 префикс; если файл уже есть — предлагает открыть.

### Автодополнение

1. **phpactor** (если бинарь найден) — полноценный PHP LSP: классы, методы, свойства, функции, сигнатуры, переходы к определению и т.д. Запускается как `phpactor language-server`.
2. **Laravel LSP** (если проект Laravel, т.е. в корне есть `artisan`) — роуты, Blade, config, env, переводы, Eloquent, валидация и прочая Laravel-специфика. Запускается как `laravel-lsp` со stdio.
3. **Встроенный fallback** включается автоматически, если phpactor не найден:
   - имена классов/интерфейсов/трейтов/enum и функций верхнего уровня из воркспейса;
   - методы и свойства после `$var->` / `$var?->` (тип переменной определяется по `@var`, `new Foo`, типам параметров, `catch`);
   - статические методы, свойства и константы после `ClassName::`, `self::`, `static::`, `parent::`;
   - наследование по `extends` учитывается (в пределах индекса).
   - Это regex-индекс (`src/phpIndexer.ts`), а не полноценный парсер — для продакшена нужен phpactor/php-parser.

Поиск бинарей: абсолютный путь из настроек → `PATH` → глобальный `vendor/bin` Composer (`~/.config/composer/vendor/bin`, `~/.composer/vendor/bin`, `%APPDATA%/Composer/vendor/bin`) → `~/.local/bin`, `~/bin` (на Windows — `~/scoop/shims`). Последние важны, если VS Code запущен из GUI с урезанным `PATH`.

## Подсветка как в PhpStorm

1. Выбрать тему: `Ctrl+K Ctrl+T` → **PHPStorm Islands Dark (PHP IDE)** (новая тема PhpStorm по умолчанию, 2025.3+) или **PHPStorm Darcula (PHP IDE)** (классическая Darcula). Или в настройках профиля: `"workbench.colorTheme": "PHPStorm Islands Dark (PHP IDE)"`.
2. Расширение добавляет **семантическую подсветку** PHP (LSP-серверы phpactor/laravel-lsp semanticTokens не отдают, поэтому разметка своя, эвристическая):
   - `namespace` и сегменты `use` импортов;
   - классы / интерфейсы / трейты / enum (объявления, `new`, `extends`, `implements`, `instanceof`, типы параметров и возврата);
   - функции и методы (объявления, вызовы `->method()`, `Class::method()`);
   - свойства (`->property`, объявления с модификаторами, promoted-свойства);
   - переменные и параметры;
   - константы (`const`, `case`, `Class::CONST`);
   - строки, комментарии, heredoc/nowdoc и HTML вне `<?php ... ?>` не размечаются.
3. Отключить при необходимости: `"phpIde.semanticHighlighting.enabled": false`.

Палитра **Islands Dark**: фон `#191A1C`, текст `#BCBEC4`, ключевые слова `#CF8E6D`, строки `#6AAB73`, числа `#2AACB8`, комментарии `#7A7E85`, функции/методы `#56A8F5`, типы (классы/интерфейсы/enum) `#86985D`, константы и свойства `#C77DBB`, переменные и параметры `#BCBEC4`, атрибуты `#B3AE60`, пунктуация `#CF8E6D`, акцент `#3474F0`.

Палитра **Darcula**: фон `#2B2B2B`, текст `#A9B7C6`, ключевые слова `#CC7832`, строки `#6A8759`, числа `#6897BB`, комментарии `#808080`, функции/методы `#FFC66D`, переменные/свойства/константы `#9876AA`, атрибуты `#BBB529`.

Ограничения: эвристика regex-уровня — возможны неточности на сложных выражениях (например, использование параметра внутри тела функции красится как переменная). Для точной семантической подсветки нужен LSP с `textDocument/semanticTokens` (phpactor его пока не предоставляет).

## Установка LSP-серверов

```sh
# Laravel LSP (официальный, требует PHP >= 8.2)
composer global require laravel/lsp

# phpactor: вариант 1 — phar
curl -L -o ~/.local/bin/phpactor https://github.com/phpactor/phpactor/releases/latest/download/phpactor.phar
chmod +x ~/.local/bin/phpactor

# phpactor: вариант 2 — composer (может упереться в policy advisories Composer 2.11)
composer global require phpactor/phpactor
```

> В этом окружении уже установлены: `laravel-lsp` v0.0.32 в `~/.config/composer/vendor/bin` и phpactor 2026.11.22.0 как phar-обёртка `~/.local/bin/phpactor` (запускает `php -d extension=iconv.so ...`, т.к. в системном php.ini расширение iconv не включено).

## Запуск расширения

```sh
npm install
npm test          # компиляция + unit-тесты (15 шт.)
```

**Вариант A — отладка (F5):** открыть папку проекта в VS Code и нажать F5 (конфигурация «Run Extension (PHP IDE)» уже в `.vscode/launch.json`). В открывшемся окне Extension Development Host открыть `examples/demo-project` и проверить фичи.

**Вариант B — установка VSIX:**

```sh
npx @vscode/vsce package --allow-missing-repository
code --install-extension php-ide-0.0.1.vsix
```

## Установка на другом компьютере через GitHub Releases

В репозитории есть workflow `.github/workflows/release.yml`: при пуше тега `v*` GitHub Actions собирает проект, прогоняет тесты, упаковывает VSIX и прикрепляет к релизу файл с постоянным именем **`php-ide.vsix`**.

### Первичная настройка репозитория

```sh
cd "/home/lanser/Documents/Default Project"
git init
git add .
git commit -m "PHP IDE extension prototype v0.0.1"
gh repo create php-ide --private --source=. --remote=origin --push
git tag v0.0.1
git push origin v0.0.1
```

После пуша тега зайди в **Actions → Release VSIX** и дождись релиза `v0.0.1` (VSIX будет в разделе Releases). Для следующей версии: поднять `version` в `package.json`, закоммитить, `git tag v0.0.2 && git push origin v0.0.2`.

### Установка на другом компьютере

```sh
# скачать VSIX последнего релиза (имя файла постоянное)
curl -fsSL -o /tmp/php-ide.vsix \
  https://github.com/Lanser0614/php-ide/releases/latest/download/php-ide.vsix

# установить в профиль Code OSS / VS Code
code --profile "PHP Laravel Extension" --install-extension /tmp/php-ide.vsix --force
```

Или через GitHub CLI:

```sh
gh release download --repo Lanser0614/php-ide --pattern php-ide.vsix --dir /tmp --clobber
code --profile "PHP Laravel Extension" --install-extension /tmp/php-ide.vsix --force
```

Вручную: **Releases → последний релиз → `php-ide.vsix` → Extensions → `...` → Install from VSIX...**.

Если репозиторий приватный, ссылку `curl` замени на скачивание через `gh release download` (с авторизованным `gh`) или добавь `Authorization: token ...`. Обновления — повторить скачивание нового релиза и `--force` (автообновления у VSIX-установки нет; для автообновлений нужна публикация в Open VSX / VS Marketplace).

## Настройки

| Настройка | По умолчанию | Описание |
| --- | --- | --- |
| `phpIde.phpactor.enabled` | `true` | Запускать phpactor LSP |
| `phpIde.phpactor.path` | `phpactor` | Имя из PATH / абсолютный путь |
| `phpIde.laravelLsp.enabled` | `true` | Запускать Laravel LSP в Laravel-проектах |
| `phpIde.laravelLsp.path` | `laravel-lsp` | Имя из PATH / абсолютный путь |
| `phpIde.laravelLsp.phpEnvironment` | `auto` | `auto` / `herd` / `valet` / `sail` / `lando` / `ddev` / `local`. При `auto` подхватывается `Laravel.phpEnvironment` официального расширения, если задан |
| `phpIde.laravelLsp.memoryLimit` | `512M` | `memory_limit` процесса Laravel LSP |
| `phpIde.semanticHighlighting.enabled` | `true` | Семантическая подсветка PHP (классы, методы, свойства, переменные, параметры, константы, namespace) |

## Структура проекта

```
src/
  extension.ts        активация, команда «PHP: Новый класс»
  classGenerator.ts   чистые функции: PSR-4, FQCN, генерация кода класса (без vscode)
  lsp.ts              LSP-клиенты phpactor и laravel-lsp (vscode-languageclient)
  completion.ts       встроенный fallback-autocomplete
  phpIndexer.ts       regex-индексатор PHP-файлов (без vscode)
  semanticTokens.ts   расчёт семантических токенов PHP (без vscode)
  semanticProvider.ts регистрация DocumentSemanticTokensProvider
themes/
  phpstorm-islands-dark.json  тема «PHPStorm Islands Dark (PHP IDE)»
  phpstorm-darcula.json       тема «PHPStorm Darcula (PHP IDE)»
test/
  classGenerator.test.ts
  phpIndexer.test.ts
  semanticTokens.test.ts
examples/demo-project/  демо-проект с composer.json (PSR-4 App\ => src/)
```

## Что дальше (до полноценной IDE)

- Собрать брендированный **Code OSS** (product.json, иконки, встроенное расширение в сборку) — но уже после стабилизации фич.
- Code Action «Создать класс» прямо из места использования / импорта.
- Автодобавление `use` при автодополнении класса.
- Полноценный LSP-клиент к phpactor как единственный источник правды вместо regex-fallback (или замена fallback на php-parser).
- Интеграционные тесты в Extension Host.
