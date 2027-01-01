# PHP IDE (прототип)

Прототип PHP IDE для **Code OSS / VS Code**: создание классов по PSR-4, автодополнение через LSP и встроенный fallback-autocomplete.

## Установка из GitHub в профиль PHP Laravel developer

Понадобятся Code OSS или VS Code с командой `code` и GitHub CLI (`gh`) с доступом к [приватному репозиторию](https://github.com/Lanser0614/php-ide). На новом компьютере войдите через `gh auth login`, если ещё не авторизованы.

**Первое использование.** Создайте отдельный профиль и дождитесь открытия пустого окна. Если профиль уже существует, пропустите этот шаг.

```sh
code --new-window --profile "PHP Laravel developer"
```

**Установка и обновление.** Запустите из любой папки. Команда скачает готовый VSIX последнего стабильного релиза во временный каталог. Сборка через npm не требуется.

```sh
dest="$(mktemp -d)" &&
gh release download --repo Lanser0614/php-ide --pattern php-ide.vsix --dir "$dest" &&
code --profile "PHP Laravel developer" --install-extension "$dest/php-ide.vsix" --force
```

Проверьте версию и откройте проект, выполнив команды из корня Laravel-приложения. Последняя команда привяжет выбранный профиль к этой папке.

```sh
code --profile "PHP Laravel developer" --list-extensions --show-versions | grep -F 'local.php-ide@'
code --profile "PHP Laravel developer" .
```

Если окно уже открыто, выполните `Developer: Reload Window`. Для ручной установки скачайте `php-ide.vsix` из [последнего релиза](https://github.com/Lanser0614/php-ide/releases/latest) и вызовите `Extensions: Install from VSIX...` в нужном профиле.

Есть и готовый скрипт `install.sh` в репозитории — он ставит профиль, расширение, Atom Material Icons, IntelliJ keymap и тему. С флагом `INSTALL_LSP=1` он дополнительно установит LSP-серверы (phpactor phar + `composer global require laravel/lsp`):

```sh
INSTALL_LSP=1 ./install.sh
```

Без этого флага Phpactor и Laravel LSP устанавливаются отдельно (раздел ниже).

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
- В палитре выбирается самый длинный PSR-4 префикс и его первый каталог. В проводнике сохраняется выбранный каталог, даже если для одного префикса их несколько.
- Для абсолютных имён в extends и implements указывайте начальный обратный слэш, например `\App\Models\Model` или `\Countable`. Существующий файл расширение предложит открыть, даже если он появился, пока вы отвечали на вопросы.

### Автодополнение

1. **phpactor** (если бинарь найден) — полноценный PHP LSP: классы, методы, свойства, функции, сигнатуры, переходы к определению и т.д. Запускается как `phpactor language-server`.
2. **Laravel LSP** (если проект Laravel, т.е. в корне есть `artisan`) — роуты, Blade, config, env, переводы, Eloquent, валидация и прочая Laravel-специфика. Запускается как `laravel-lsp` со stdio.
3. **Встроенный fallback** работает в каждой папке, пока Phpactor не зарегистрировал автодополнение:
   - имена классов/интерфейсов/трейтов/enum и функций верхнего уровня из воркспейса;
   - методы и свойства после `$var->` / `$var?->` (тип переменной определяется по `@var`, `new Foo`, типам параметров, `catch`);
   - статические методы, свойства и константы после `ClassName::`, `self::`, `static::`, `parent::`;
   - наследование по `extends` учитывается (в пределах индекса).
   - Это regex-индекс (`src/phpIndexer.ts`), а не полноценный парсер — для продакшена нужен phpactor/php-parser.

Поиск бинарей: абсолютный путь из настроек → `PATH` → глобальный `vendor/bin` Composer (`~/.config/composer/vendor/bin`, `~/.composer/vendor/bin`, `%APPDATA%/Composer/vendor/bin`) → `~/.local/bin`, `~/bin` (на Windows — `~/scoop/shims`). Последние важны, если VS Code запущен из GUI с урезанным `PATH`.

### Методы Eloquent

Откройте корень Laravel-проекта с установленными зависимостями Composer. Подсказки Eloquent работают с Phpactor и отдельно от него. Для вызова вручную нажмите Ctrl+Space после стрелки, двойного двоеточия или внутри первого строкового аргумента.

```php
use App\Models\OrderRequest;

$orders = OrderRequest::query()
    ->where('user_id', $request->user()->id)
    ->with('items.product')
    ->orderByDesc('created_at')
    ->get();
```

- Методы и сигнатуры берутся из исходников установленного Laravel или отдельных пакетов Illuminate. Поддерживаются локальные scope-методы с префиксом scope и атрибутом #[Scope].
- После first() доступны свойства и методы модели, после get() — методы коллекции. Для with() распознаются вложенные связи через точку.
- Для подсказок колонок используются PHPDoc, fillable, casts и простые миграции Schema::create/table. Встроенный провайдер читает PHP как текст, без запуска Artisan и обращения к БД. Сложные миграции, нерегулярные имена таблиц, динамические макросы и пользовательские билдеры могут распознаваться частично.
- Если Phpactor выбрал другое объявление Illuminate\Database\Eloquent\Builder, расширение проверяет путь через index:query и повторно индексирует только штатный Builder.php. Диагностика передаётся без фильтрации. Результат проверки виден в панели «Вывод → PHP IDE».
- Для сборки Phpactor, которой требуется iconv, включите модуль в конфигурации PHP CLI. Флаг -d в обёртке может действовать только на основной процесс. При ошибке проверьте доступность iconv также в дочерних процессах диагностики и Code Actions.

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

## Разработка расширения

Запускайте команды из корня репозитория расширения.

```sh
npm ci
npm test
npm run package
```

Для отладки откройте папку расширения в VS Code, нажмите F5 и в открывшемся окне Extension Development Host выберите `examples/demo-project`.

Для следующего выпуска обновите версию в `package.json` и `package-lock.json`. После отправки соответствующего тега `v*` GitHub Actions запускает тесты и публикует `php-ide.vsix` в GitHub Releases. [Состояние сборок](https://github.com/Lanser0614/php-ide/actions/workflows/release.yml).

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
  eloquentCompletion.ts  методы Laravel, модели, связи и типы в цепочках
  phpactorIndex.ts    проверка пути Eloquent Builder в индексе Phpactor
  phpText.ts          разбор импортов и маскирование строк, комментариев и HTML
  phpIndexer.ts       regex-индексатор PHP-файлов (без vscode)
  semanticTokens.ts   расчёт семантических токенов PHP (без vscode)
  semanticProvider.ts регистрация DocumentSemanticTokensProvider
themes/
  phpstorm-islands-dark.json  тема «PHPStorm Islands Dark (PHP IDE)»
  phpstorm-darcula.json       тема «PHPStorm Darcula (PHP IDE)»
test/
  classGenerator.test.ts
  eloquentCompletion.test.ts
  extension.test.ts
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
