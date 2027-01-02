import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { withVscode } from './withVscode';
import {
    findClassOffset,
    findMethodOffset,
    offsetToPosition,
    routeActionAt,
} from '../src/routeAction';

test('routeActionAt: [Controller::class, \'method\']', () => {
    const line = `Route::get('/catalog', [CatalogController::class, 'index'])->name('catalog.index');`;
    const methodIndex = line.indexOf("'index'") + 1;
    assert.deepEqual(routeActionAt(line, methodIndex), {
        controller: 'CatalogController',
        method: 'index',
        kind: 'method',
    });
    const classIndex = line.indexOf('CatalogController') + 3;
    assert.deepEqual(routeActionAt(line, classIndex), {
        controller: 'CatalogController',
        method: 'index',
        kind: 'class',
    });
});

test('routeActionAt: \'Namespace\\Controller@method\'', () => {
    const line = `Route::get('/x', 'App\\Http\\Controllers\\CatalogController@index');`;
    const methodIndex = line.indexOf('@index') + 1;
    assert.deepEqual(routeActionAt(line, methodIndex), {
        controller: 'App\\Http\\Controllers\\CatalogController',
        method: 'index',
        kind: 'method',
    });
    const classIndex = line.indexOf('CatalogController') + 3;
    assert.deepEqual(routeActionAt(line, classIndex), {
        controller: 'App\\Http\\Controllers\\CatalogController',
        method: 'index',
        kind: 'class',
    });
});

test('routeActionAt: вне действия возвращает null', () => {
    const line = `Route::get('/plain', function () { return view('home'); });`;
    assert.equal(routeActionAt(line, 10), null);
});

test('findMethodOffset находит имя метода', () => {
    const content = `<?php
namespace App\\Http\\Controllers;
class CatalogController
{
    public function index(Request $request)
    {
        return view('catalog');
    }
}
`;
    const offset = findMethodOffset(content, 'index');
    assert.ok(offset > 0);
    assert.equal(content.slice(offset, offset + 5), 'index');
});

test('findClassOffset находит имя класса', () => {
    const content = `<?php
namespace App\\Http\\Controllers;
final class CatalogController
{
}
`;
    const offset = findClassOffset(content, 'CatalogController');
    assert.ok(offset > 0);
    assert.equal(content.slice(offset, offset + 17), 'CatalogController');
});

test('offsetToPosition считает строку и символ', () => {
    const content = 'ab\ncd\nef';
    assert.deepEqual(offsetToPosition(content, 7), { line: 2, character: 1 });
    assert.deepEqual(offsetToPosition(content, 6), { line: 2, character: 0 });
});

test('routeActionAt: полное имя класса', () => {
    const line = `Route::get('/x', [Admin\\UserController::class, 'index']);`;
    assert.equal(routeActionAt(line, line.indexOf("'index'") + 1)?.controller, 'Admin\\UserController');
});

test('Переход к контроллеру остаётся в своём приложении и сверяет namespace', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-route-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const write = (name: string, text = '') => {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    };
    const controller = (namespace: string) => `<?php\nnamespace ${namespace};\nclass UserController { public function index() {} }`;
    for (const app of ['one', 'two']) {
        write(app + '/artisan');
        write(app + '/composer.json', '{"autoload":{"psr-4":{"App\\\\":"app/"}}}');
        write(app + '/app/Http/Controllers/UserController.php', controller('App\\Http\\Controllers'));
    }
    // Класс вне PSR-4 находится поиском. Одноимённый файл с другим namespace не подходит.
    write('two/a/UserController.php', controller('Other'));
    write('two/modules/UserController.php', controller('Modules\\Admin'));
    write('one/modules/UserController.php', controller('Modules\\Admin'));

    const file = (fsPath: string) => ({ scheme: 'file', fsPath });
    const walk = (root: string): string[] => fs.readdirSync(root, { withFileTypes: true })
        .flatMap(entry => entry.isDirectory() ? walk(path.join(root, entry.name)) : [path.join(root, entry.name)]);
    let provider!: vscode.DefinitionProvider;
    const folder = { name: 'apps', index: 0, uri: file(dir) };
    const routes = withVscode({
        Uri: { file }, Position: class {}, Location: class { constructor(public uri: unknown) {} },
        RelativePattern: class { constructor(public base: { fsPath: string }) {} },
        languages: { registerDefinitionProvider: (_: unknown, value: vscode.DefinitionProvider) => { provider = value; } },
        workspace: {
            workspaceFolders: [folder], getWorkspaceFolder: () => folder,
            fs: { readFile: async (uri: { fsPath: string }) => fs.readFileSync(uri.fsPath) },
            // Шаблон намеренно не сужаем: расширение само отбрасывает файлы чужого приложения.
            findFiles: async () => walk(dir).filter(name => path.basename(name) === 'UserController.php').map(file),
        },
    }, () => require('../src/routeDefinition') as typeof import('../src/routeDefinition'));
    routes.registerRouteDefinition();
    const target = async (app: string, name: string) => {
        const text = `<?php\nRoute::get('/', [${name}::class, 'index']);`;
        const found = await provider.provideDefinition({ uri: file(path.join(dir, app, 'routes/web.php')), getText: () => text, offsetAt: () => text.indexOf("'index'") + 1 } as never,
            {} as never, { isCancellationRequested: false } as never) as vscode.Location | undefined;
        return found && path.relative(dir, found.uri.fsPath).split(path.sep).join('/');
    };
    assert.equal(await target('two', '\\App\\Http\\Controllers\\UserController'), 'two/app/Http/Controllers/UserController.php');
    assert.equal(await target('one', '\\App\\Http\\Controllers\\UserController'), 'one/app/Http/Controllers/UserController.php');
    assert.equal(await target('two', '\\Modules\\Admin\\UserController'), 'two/modules/UserController.php');
    assert.equal(await target('two', '\\Missing\\UserController'), undefined);
});
