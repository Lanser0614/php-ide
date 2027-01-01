# PHP IDE (прототип)

Прототип PHP IDE для **Code OSS / VS Code**: создание классов по PSR-4, автодополнение через LSP и встроенный fallback-autocomplete.


## Установка из GitHub в профиль PHP Laravel developer


Репозиторий публичный: нужны только Code OSS/VS Code с командой `code` и `curl`. GitHub CLI и авторизация не обязательны.

**Первое использование.** Создайте отдельный профиль и дождитесь открытия пустого окна. Если профиль уже существует, пропустите этот шаг.

```sh
code --new-window --profile "PHP Laravel developer"
```

**Установка и обновление.** Команда скачает последний стабильный VSIX и поставит его в профиль. Сборка через npm не требуется.

```sh
curl -fsSL -o /tmp/php-ide.vsix \
  https://github.com/Lanser0614/php-ide/releases/latest/download/php-ide.vsix
code --profile "PHP Laravel developer" --install-extension /tmp/php-ide.vsix --force
```

Проверьте версию и откройте проект (последняя команда привяжет профиль к папке):

```sh
code --profile "PHP Laravel developer" --list-extensions --show-versions | grep -F 'local.php-ide@'
code --profile "PHP Laravel developer" .
```

Если окно уже открыто, выполните `Developer: Reload Window`. Для ручной установки: скачайте `php-ide.vsix` из [последнего релиза](https://github.com/Lanser0614/php-ide/releases/latest) и вызовите `Extensions: Install from VSIX...` в нужном профиле.

> **Важно:** после установки убедитесь, что расширение включено. Откройте **Extensions → Installed**, найдите **«PHP IDE (прототип)»** и, если оно в состоянии Disabled, нажмите **Enable**, затем `Developer: Reload Window`. Без включённого расширения его темы («PHPStorm Islands Dark (PHP IDE)»), команда «PHP: Новый класс» и семантическая подсветка не загрузятся.

**Полная установка скриптом.** Готовый `install.sh` ставит профиль, расширение, Atom Material Icons, IntelliJ keymap и тему; с `INSTALL_LSP=1` — ещё phpactor и laravel/lsp:

```sh
curl -fsSL https://raw.githubusercontent.com/Lanser0614/php-ide/master/install.sh | INSTALL_LSP=1 bash
```

> `install.sh` внутри использует `gh` для скачивания релиза и keymap, поэтому для него нужен `gh auth login`. Вариант с `curl` + `code --install-extension` выше работает без авторизации.

### Обновление после `git push`

Чтобы обновление стало доступно на других компьютерах, его нужно выпустить релизом: поднимите `version` в `package.json`, закоммитьте и отправьте тег `v*` — GitHub Actions соберёт и опубликует новый `php-ide.vsix`.

```sh
git add . && git commit -m "v0.0.3"
git tag v0.0.3 && git push origin master v0.0.3
```

На компьютере с уже установленным расширением повторите ту же команду установки — скачается новый релиз, а `--force` обновит расширение:

```sh
curl -fsSL -o /tmp/php-ide.vsix \
  https://github.com/Lanser0614/php-ide/releases/latest/download/php-ide.vsix
code --profile "PHP Laravel developer" --install-extension /tmp/php-ide.vsix --force
```

Затем `Developer: Reload Window`. Если просто запушить код без нового тега — релиз останется прежним, и установка скачает старую версию.

Обновить можно и прямо из редактора: `Ctrl+Shift+P` → **`php-ide-update`** (в палитре «PHP IDE: php-ide-update»; команда качает последний `php-ide.vsix` с GitHub и ставит его в профиль из настройки `phpIde.update.profile`, по умолчанию `PHP Laravel developer`).

## Что уже умеет

| Требование | Как реализовано |
| --- | --- |
| Подсветка синтаксиса PHP | Встроенная TextMate-грамматика Code OSS/VS Code + тема **PHPStorm Darcula (PHP IDE)** и семантическая подсветка (`src/semanticTokens.ts`) |
| Создание новых классов | Команда **«PHP: Новый класс»** (палитра команд или правый клик по папке в проводнике) |
| Автодополнение | LSP-клиенты для **phpactor** (общий PHP) и **laravel-lsp** (Laravel-специфика) + встроенный fallback, если phpactor не найден |

### Из контроллера к роуту

Над методом контроллера показана строка вида `GET /admin/designs/{design}/preview · admin.designs.preview`. Клик открывает нужную строку в `routes/`; если роутов несколько, появится список. То же делает команда **«PHP: Перейти к роуту»** (палитра или правый клик в контроллере). Строку можно отключить настройкой `phpIde.routes.codeLens`.

Список берётся из `php artisan route:list --json`. Если artisan запускается в Docker, укажите команду:

```json
"phpIde.artisan.command": "docker compose exec -T app php artisan"
```

Если artisan не запустился, роуты читаются прямо из файлов: так видны группы, префиксы и resource, но не роуты, созданные в цикле или пакетами.

### Вкладка Laravel Routes

Иконка **Laravel Routes** в боковой панели показывает все роуты проекта. Поиск идёт по URI, имени, контроллеру и middleware, несколько слов сужают выборку; кнопки фильтруют по HTTP-методу. Клик открывает контроллер, кнопка «Файл роутов» — строку в `routes/`. Роуты пакетов скрыты, их включает флажок. Laravel-проект может лежать и в подпапке (до трёх уровней), например `backend/`. Список обновляется после сохранения файлов роутов.

Быстрый поиск без мыши — команда **«PHP: Найти роут Laravel»**.

### Иконки классов и интерфейсов

`Preferences: File Icon Theme` → **PHP IDE Icons**. Класс — синий кубик, интерфейс — салатовая фигура из квадратов, трейт — фиолетовые слои, enum — жёлтый список. Вид определяется по содержимому файла, а не по имени, и обновляется после сохранения.

Остальные иконки (папки, JS, Docker и т.д.) берутся из Atom Material Icons, если это расширение установлено и включено. Файлы из `vendor`, `node_modules` и `storage` не сканируются.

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

### Форматирование (Laravel Pint)

PHP-файл форматируется при сохранении (`Ctrl+S` / `Cmd+S`) или командой `Format Document`. Остальные файлы проекта не меняются. Устанавливать Pint не нужно: он идёт вместе с расширением, требуется только PHP 8.2+ на компьютере. Если Pint есть в проекте (`vendor/bin/pint`), используется версия проекта.

Правила по умолчанию лежат в `config/pint.json` расширения. Чтобы изменить их, выполните **«PHP: Настроить правила форматирования (pint.json)»**: в корне проекта появится `pint.json` с этими правилами. Если такой файл есть, используется только он, поэтому результат совпадает с `vendor/bin/pint` в терминале и CI.

Скобки в `new Foo()` настраивает правило `new_with_parentheses`. Старое имя `new_with_braces` в новых версиях Pint не действует.

Отключить форматирование при сохранении:

```json
"[php]": { "editor.formatOnSave": false }
```

### Имена классов

Подсказки классов не зависят от регистра: на `prod` предлагается `Product`. Сначала идут классы проекта, затем `vendor` (от трёх букв, через индекс Phpactor). При выборе строка `use` добавляется сама; если такое короткое имя уже занято, вставляется полное. После `class` предлагается имя файла.

### Методы за интерфейсами Laravel

`Storage::disk()` по PHPDoc возвращает интерфейс, в котором нет, например, `download()`, хотя реальный класс его содержит. Расширение проверяет такой метод в исходниках установленного Laravel: если он есть в классе-реализации, ложная ошибка Phpactor скрывается, а метод появляется в автодополнении после вызова фасада. Опечатки по-прежнему подчёркиваются. Список интерфейсов — в `src/laravelContracts.ts`.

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
