# PHP IDE (прототип)

Прототип PHP IDE для **Code OSS / VS Code**: создание классов по PSR-4, автодополнение через LSP и встроенный fallback-autocomplete.

[Разработка и сопровождение](#разработка-и-сопровождение) · [Выпуск версии](#выпуск-версии) · [Настройки](#настройки) · [Структура проекта](#структура-проекта)

## Установка из GitHub в профиль PHP Laravel developer

Для установки готового VSIX нужны Code OSS / VS Code 1.90 или новее с командой `code` и `curl`. GitHub CLI и авторизация не обязательны.

**Первое использование.** Создайте отдельный профиль и дождитесь открытия пустого окна. Если профиль уже существует, пропустите этот шаг.

```sh
code --new-window --profile "PHP Laravel developer"
```

**Установка и обновление.** Команды скачивают последний стабильный VSIX и устанавливают его в профиль. Сборка через npm не требуется.

```sh
curl -fsSL -o /tmp/php-ide.vsix \
  https://github.com/Lanser0614/php-ide/releases/latest/download/php-ide.vsix &&
code --profile "PHP Laravel developer" --install-extension /tmp/php-ide.vsix --force
```

Проверьте версию и откройте проект (последняя команда привяжет профиль к папке):

```sh
code --profile "PHP Laravel developer" --list-extensions --show-versions | grep -F 'local.php-ide@'
code --profile "PHP Laravel developer" .
```

Если окно уже открыто, выполните `Developer: Reload Window`. Для ручной установки: скачайте `php-ide.vsix` из [последнего релиза](https://github.com/Lanser0614/php-ide/releases/latest) и вызовите `Extensions: Install from VSIX...` в нужном профиле.

> **Важно:** после установки убедитесь, что расширение включено. Откройте **Extensions → Installed**, найдите **«PHP IDE (прототип)»** и, если оно в состоянии Disabled, нажмите **Enable**, затем `Developer: Reload Window`. Без включённого расширения его темы («PHPStorm Islands Dark (PHP IDE)»), команда «PHP: Новый класс» и семантическая подсветка не загрузятся.

**Полная установка скриптом.** [install.sh](https://github.com/Lanser0614/php-ide/blob/master/install.sh) создаёт профиль при необходимости, устанавливает PHP IDE, Atom Material Icons и IntelliJ Keybindings, выбирает тему Islands Dark и иконки PHP IDE. Нужны Bash, Python 3, `curl`, авторизованный GitHub CLI (`gh auth login`) и редактор версии 1.95 или новее для Atom Material Icons.

```sh
curl -fsSL https://raw.githubusercontent.com/Lanser0614/php-ide/master/install.sh | INSTALL_LSP=1 bash
```

С `INSTALL_LSP=1` скрипт также устанавливает Phpactor в `~/.local/bin` и запускает `composer global require laravel/lsp`. Без PHP он пропускает оба сервера, без Composer — только Laravel LSP. Для установки без серверов уберите `INSTALL_LSP=1`. Если команда редактора отличается от `code`, задайте `CODE_BIN`. Для нестандартного каталога данных задайте `CODE_USER_DATA_DIR` (родитель каталога `User`).

### Обновление установленного расширения

В палитре команд (`Ctrl+Shift+P`) выберите **PHP IDE: php-ide-update**. Команда скачивает последний релиз через `curl`, сверяет SHA-256 и версию внутри VSIX с файлом `php-ide.json` из того же релиза, устанавливает его в профиль из `phpIde.update.profile` и предлагает перезагрузить окно. Если вы используете другой профиль, укажите его имя перед обновлением. Если команда редактора отличается от `code`, задайте переменную окружения `CODE_BIN` и перезапустите редактор.

Для обновления из терминала повторите установку VSIX выше и выполните `Developer: Reload Window`. Если версия не изменилась, сравните вывод `--list-extensions --show-versions` для нужного профиля с [последним релизом](https://github.com/Lanser0614/php-ide/releases/latest). Обычный push в ветку не публикует [новую версию](#выпуск-версии).

## Что уже умеет

| Требование | Как реализовано |
| --- | --- |
| Подсветка синтаксиса PHP | Встроенная TextMate-грамматика Code OSS/VS Code + тема **PHPStorm Darcula (PHP IDE)** и семантическая подсветка (`src/semanticTokens.ts`) |
| Создание новых классов | Команда **«PHP: Новый класс»** (палитра команд или правый клик по папке в проводнике) |
| Автодополнение | LSP-клиенты для **phpactor** (общий PHP) и **laravel-lsp** (Laravel-специфика) + встроенный fallback, если phpactor не найден |

### Поиск использований по Ctrl + клик

В PHP-файле нажмите `Ctrl` и щёлкните левой кнопкой по имени в объявлении класса, интерфейса, трейта, enum, метода, функции, свойства или константы. Если использование одно, редактор сразу перейдёт к нему. Если их несколько, внизу откроется панель «Использования PHP» с путями и номерами строк. Если в строке несколько совпадений, рядом указан номер столбца. Наведите мышь на строку списка, и рядом появится код этого места с подсветкой. Клик или Enter открывает выбранное место, `Ctrl+F` в панели ищет по списку. На вызове тот же жест ведёт к объявлению.

Поиск использует провайдеры ссылок VS Code, например Phpactor. Если ничего не найдено и Phpactor не запущен, расширение сообщит об этом. Нужна включённая настройка `editor.links`. На macOS используйте `Cmd` вместо `Ctrl`. Если для нескольких курсоров задано `editor.multiCursorModifier: ctrlCmd`, редактор открывает ссылки по `Alt` + клик.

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
- Для вложенного приложения расширение берёт `composer.json` из папки с ближайшим `artisan`. При запуске из палитры оно ориентируется на активный файл. Если проект определить не удалось и вариантов несколько, появится выбор проекта.
- Спрашивает модификатор (`class`, `final class`, `abstract class`, `readonly class`), `extends` и `implements` (опционально).
- Создаёт каталоги, файл с `declare(strict_types=1)`, `namespace`, телом класса, открывает его и ставит курсор внутрь.
- В палитре выбирается самый длинный PSR-4 префикс и его первый каталог. В проводнике сохраняется выбранный каталог, даже если для одного префикса их несколько.
- Для абсолютных имён в extends и implements указывайте начальный обратный слэш, например `\App\Models\Model` или `\Countable`. Существующий файл расширение предложит открыть, даже если он появился, пока вы отвечали на вопросы.

### Автодополнение

Если в одной папке открыты несколько Laravel-приложений, каждое получает свой индекс и отдельные клиенты Phpactor и Laravel LSP. При запуске расширение ищет `artisan` на глубине до трёх уровней, как для вкладки Laravel Routes. Для более глубокой структуры добавьте папку приложения в рабочую область VS Code.

1. **phpactor** (если бинарь найден) — полноценный PHP LSP: классы, методы, свойства, функции, сигнатуры, переходы к определению и т.д. Запускается как `phpactor language-server`.
2. **Laravel LSP** (если проект Laravel, т.е. в корне есть `artisan`) — роуты, Blade, config, env, переводы, Eloquent, валидация и прочая Laravel-специфика. Запускается как `laravel-lsp` со stdio.
3. **Встроенный fallback** работает в каждой папке, пока Phpactor не зарегистрировал автодополнение:
   - имена классов/интерфейсов/трейтов/enum и функций верхнего уровня из воркспейса;
   - методы и свойства после `$var->` / `$var?->` (тип переменной определяется по `@var`, `new Foo`, типам параметров, `catch`);
   - статические методы, свойства и константы после `ClassName::`, `self::`, `static::`, `parent::`;
   - наследование по `extends` учитывается (в пределах индекса).
   - При открытии PHP-файла расширение в фоне читает файлы проекта порциями без ограничения в 3000 файлов. После сохранения оно обновляет индекс изменённого файла при следующем запросе подсказок.
   - Это regex-индекс (`src/phpIndexer.ts`), а не полноценный парсер — для продакшена нужен phpactor/php-parser.

Для сервера можно задать абсолютный путь или относительный путь, например `vendor/bin/phpactor`. Относительный путь проверяется сначала в папке приложения, затем в корне рабочей области. Если задано только имя команды, расширение ищет её в `PATH`, затем в глобальном `vendor/bin` Composer и в `~/.local/bin`, `~/bin` (на Windows — `~/scoop/shims`).

### Форматирование (Laravel Pint)

PHP-файл форматируется при сохранении (`Ctrl+S` / `Cmd+S`) или командой `Format Document`, если в проекте есть `pint.json` или `vendor/bin/pint` либо задана команда `phpIde.pint.command`. В остальных проектах расширение не меняет код. Сначала оно берёт команду из настройки, затем `vendor/bin/pint` проекта, затем Pint из VSIX. Для встроенной версии нужен PHP CLI 8.2+.

Чтобы включить форматирование, выполните команду **«PHP: Настроить правила форматирования (pint.json)»**. Она копирует правила из `config/pint.json` расширения в корень проекта или открывает существующий `pint.json`. Если в проекте есть Pint, но нет `pint.json`, действует стандартный набор правил Pint. Для совпадения с CI используйте ту же версию Pint и тот же файл правил.

Pint обрабатывает временную копию открытого файла. Команде нужен доступ к временному каталогу компьютера и файлу правил. Расширение пропускает `*.blade.php`, файлы в `vendor/`, `node_modules/`, корневых `storage/` и `bootstrap/cache/`, а также исключения из `exclude`, `notName` и `notPath`.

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
- Для подсказок колонок используются PHPDoc, fillable, casts и простые миграции Schema::create/table. Расширение разбирает метод `up()`, применяет миграции по имени файла и учитывает `renameColumn` и `dropColumn`. Встроенный провайдер читает PHP как текст, без запуска Artisan и обращения к БД. Сложные миграции, нерегулярные имена таблиц, динамические макросы и пользовательские билдеры могут распознаваться частично.
- Если Phpactor выбрал другое объявление Illuminate\Database\Eloquent\Builder, расширение проверяет путь через index:query и повторно индексирует только штатный Builder.php. Результат проверки виден в панели «Вывод → PHP IDE».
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

## Разработка и сопровождение

### Локальные проверки

Запускайте команды из корня репозитория. В GitHub Actions используется Node.js 22. Для тестов установщика нужны Python 3 и Bash.

```sh
npm ci
npm test
python3 test/installer_test.py
```

`npm test` компилирует TypeScript, собирает расширение в `out/extension.js` через esbuild ([scripts/bundle.js](https://github.com/Lanser0614/php-ide/blob/master/scripts/bundle.js)), создаёт `out/php-ide-icon-theme.json` и запускает тесты из `out/test/*.test.js`. Для проверки одного модуля после изменений выполните, например, `npm run compile && node --test out/test/pint.test.js`.

Тесты `install.sh` запускаются отдельно. Они используют временный профиль и подменяют `code`, `gh` и `curl`. GitHub Actions выполняет оба набора и пробную сборку VSIX при каждом push и pull request, а при выпуске — оба набора перед публикацией.

### Отладка в редакторе

1. Откройте корень репозитория в VS Code. Для проверки встроенного Pint сначала выполните `node scripts/fetch-pint.js`. При запуске через F5 редактор выполняет только `npm run compile`.
2. Нажмите F5 и откройте `examples/demo-project` в окне Extension Development Host. В `src/Services/UserService.php` проверьте подсказки `getName()` после `$user->` и `find()` после `User::`.
3. Для проверки Laravel Routes используйте локальный тестовый проект с `artisan`. Демо-проект содержит только пример PSR-4.

| Симптом | Что проверить |
| --- | --- |
| Роуты видны, а Laravel LSP не запустился | Проверьте сообщения запуска в «Вывод → PHP IDE» и путь `phpIde.laravelLsp.path`. Вложенные приложения поддерживаются до трёх уровней. Более глубокое добавьте в рабочую область отдельной папкой. После добавления папки перезагрузите окно. |
| Видны только роуты из файлов | В корне тестового Laravel-проекта проверьте `php artisan route:list --json --no-ansi`. Для Docker задайте в `phpIde.artisan.command` только команду запуска Artisan. Расширение добавляет аргументы само. Затем выполните «PHP: Обновить роуты Laravel». |
| PHP не форматируется | Проверьте, что в проекте есть `pint.json` или `vendor/bin/pint`. Вызовите `Format Document With...` и выберите PHP IDE. Проверьте сообщение Pint в строке состояния, доступность `php` и [исключения форматирования](#форматирование-laravel-pint). |

### Сборка VSIX

`npm run package` запускает `@vscode/vsce` и создаёт `php-ide-<версия>.vsix` в корне репозитория. Перед упаковкой `vscode:prepublish` компилирует расширение и вызывает [scripts/fetch-pint.js](https://github.com/Lanser0614/php-ide/blob/master/scripts/fetch-pint.js). При первой сборке нужны доступ к npm и GitHub, а также `curl`.

Скрипт проверяет SHA-256 файла `bin/pint.phar`. Если файла нет или сумма отличается, он скачивает Pint и лицензию. При обновлении встроенного Pint меняйте `VERSION` и `SHA256` вместе и проверяйте совместимость с PHP 8.2.

Проверьте Pint, его лицензию, правила, точку входа и тему иконок в готовом VSIX. Для каждого из пяти файлов `unzip` должен вывести `OK`.

```sh
version=$(node -p "require('./package.json').version")
unzip -t "php-ide-$version.vsix" \
  extension/bin/pint.phar extension/bin/PINT-LICENSE.md \
  extension/config/pint.json extension/out/extension.js \
  extension/out/php-ide-icon-theme.json
```

После правок README тоже запускайте `npm run package`. В `package.json` нет поля `repository`, поэтому `vsce` отклоняет относительные ссылки на файлы. Для файлов используйте полные ссылки на GitHub, для разделов README — ссылки вида `#сборка-vsix`.

### Выпуск версии

1. Обновите версию в `package.json` и `package-lock.json`. Для выпуска исправлений подходит `npm version patch --no-git-tag-version`. Команда обновляет оба файла без коммита и тега.
2. Выполните [локальные проверки](#локальные-проверки) и [сборку VSIX](#сборка-vsix). Проверьте `git diff -- package.json package-lock.json` и включите оба файла в коммит выпуска.
3. На коммите выпуска создайте и отправьте тег `vX.Y.Z`, где `X.Y.Z` совпадает с версией расширения. [Процесс Release VSIX](https://github.com/Lanser0614/php-ide/blob/master/.github/workflows/release.yml) запускается для тегов `v*` и останавливается, если тег не совпадает с версией в `package.json`. `install.sh` принимает только числовой формат `vX.Y.Z` и сверяет версию внутри архива с тегом.
4. Проверьте [результат сборки](https://github.com/Lanser0614/php-ide/actions/workflows/release.yml) и файлы `php-ide.vsix` и `php-ide.json` в [GitHub Releases](https://github.com/Lanser0614/php-ide/releases). Эти имена используют установщик и команда обновления. В `php-ide.json` записаны версия и SHA-256, без него обновление из редактора не сработает.

Для пробной сборки запустите **Release VSIX → Run workflow** на ветке. В результате появится артефакт `php-ide-vsix` с файлами `php-ide.vsix` и `php-ide.json`. Шаг публикации релиза выполняется только для тегов с префиксом `v`.

## Настройки

| Настройка | По умолчанию | Описание |
| --- | --- | --- |
| `phpIde.phpactor.enabled` | `true` | Запускать phpactor LSP |
| `phpIde.phpactor.path` | `phpactor` | Имя команды или путь к Phpactor |
| `phpIde.laravelLsp.enabled` | `true` | Запускать Laravel LSP в Laravel-проектах |
| `phpIde.laravelLsp.path` | `laravel-lsp` | Имя команды или путь к Laravel LSP |
| `phpIde.laravelLsp.phpEnvironment` | `auto` | `auto` / `herd` / `valet` / `sail` / `lando` / `ddev` / `local`. При `auto` подхватывается `Laravel.phpEnvironment` официального расширения, если задан |
| `phpIde.laravelLsp.memoryLimit` | `512M` | `memory_limit` процесса Laravel LSP |
| `phpIde.semanticHighlighting.enabled` | `true` | Семантическая подсветка PHP (классы, методы, свойства, переменные, параметры, константы, namespace) |
| `phpIde.artisan.command` | `php artisan` | Команда запуска Artisan в корне Laravel-проекта |
| `phpIde.routes.codeLens` | `true` | Показывать роуты над методами контроллера |
| `phpIde.usages.ctrlClick` | `true` | Показывать использования по Ctrl + клик на объявлении. После изменения переоткройте файл |
| `phpIde.pint.command` | `""` | Команда запуска Pint. Пустая строка включает автоматический выбор версии |
| `phpIde.update.profile` | `PHP Laravel developer` | Профиль, в который `php-ide-update` устанавливает VSIX |

Для языка `[php]` расширение также задаёт `editor.defaultFormatter` = `local.php-ide` и `editor.formatOnSave` = `true`. Форматирование при сохранении действует только в [проектах с Pint](#форматирование-laravel-pint). Эти значения можно переопределить в настройках редактора.

## Структура проекта

Команды, настройки, темы и события активации объявлены в [package.json](https://github.com/Lanser0614/php-ide/blob/master/package.json). Точка входа — [src/extension.ts](https://github.com/Lanser0614/php-ide/blob/master/src/extension.ts). В таблице имена TypeScript-файлов указаны относительно `src/`.

| Область | Где искать |
| --- | --- |
| Создание классов и импорты | `classGenerator.ts` — PSR-4 и генерация класса, `classNames.ts` — подсказки имён и вставка `use` |
| Поиск использований | `phpText.ts` — имена объявлений, `usages.ts` — ссылки и запрос к провайдерам, `usagesView.ts` — панель результатов |
| Автодополнение PHP | `lsp.ts` — запуск серверов, `completion.ts` — подсказки, `workspaceIndex.ts` — обновление индекса проекта, `phpIndexer.ts` и `phpText.ts` — разбор PHP |
| Laravel и Eloquent | `laravelProject.ts` — поиск корней, `eloquentCompletion.ts` — методы и связи, `laravelContracts.ts` — реализации интерфейсов, `phpactorIndex.ts` — проверка индекса Builder, `phpactorCommands.ts` — команды Phpactor для нескольких приложений |
| Роуты | `routeStore.ts` и `routes.ts` — Artisan и разбор файлов, `routeAction.ts`, `routeDefinition.ts` и `controllerRoutes.ts` — навигация, `routesView.ts` и [media/](https://github.com/Lanser0614/php-ide/tree/master/media) — вкладка Laravel Routes |
| Форматирование | `formatter.ts` — команды редактора и выбор Pint, `pint.ts` — исключения и запуск, [config/pint.json](https://github.com/Lanser0614/php-ide/blob/master/config/pint.json) — правила |
| Подсветка и иконки | `semanticProvider.ts`, `semanticTokens.ts`, [themes/](https://github.com/Lanser0614/php-ide/tree/master/themes) — подсветка. `classIcon.ts`, `fileIcons.ts`, `iconTheme.ts`, `iconThemeSync.ts` и [icons/](https://github.com/Lanser0614/php-ide/tree/master/icons) — иконки |
| Установка и обновление | [install.sh](https://github.com/Lanser0614/php-ide/blob/master/install.sh) — настройка профиля, `update.ts` и `vsix.ts` — обновление из редактора и проверка VSIX |
| Проверки | [test/](https://github.com/Lanser0614/php-ide/tree/master/test) — тесты расширения и установщика, [examples/demo-project/](https://github.com/Lanser0614/php-ide/tree/master/examples/demo-project) — проект для ручной проверки |

## Что дальше (до полноценной IDE)

- Собрать брендированный **Code OSS** (product.json, иконки, встроенное расширение в сборку) — но уже после стабилизации фич.
- Code Action «Создать класс» прямо из места использования / импорта.
- Полноценный LSP-клиент к phpactor как единственный источник правды вместо regex-fallback (или замена fallback на php-parser).
- Интеграционные тесты в Extension Host.
