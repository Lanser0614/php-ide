import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import type { Uri, WorkspaceFolder } from 'vscode';

test('Индекс PHP: чтение файлов, обновления и миграции', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-index-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const uri = (name: string) => ({
        scheme: 'file', path: '/' + name, fsPath: path.join(root, name), toString: () => name,
    } as Uri);
    const folder: WorkspaceFolder = { uri: uri(''), name: 'app', index: 0 };
    const sources = new Map<string, string>();
    const reads: string[] = [];
    let scans = 0;
    let afterRead = () => {};
    const vscode = {
        Uri: { file: (file: string) => uri(path.relative(root, file)) },
        RelativePattern: class {},
        workspace: {
            getWorkspaceFolder: () => folder,
            findFiles: async (_pattern: unknown, _exclude: unknown, limit?: number) => {
                scans++;
                return [...sources.keys()].slice(0, limit).map(uri);
            },
            fs: { readFile: async (file: Uri) => {
                const name = file.toString();
                reads.push(name);
                const source = sources.get(name);
                if (source === undefined) throw Object.assign(new Error('FileNotFound'), { code: 'FileNotFound' });
                afterRead();
                return Buffer.from(source);
            } },
        },
    };
    const Module = require('node:module') as { _load: (id: string, ...args: unknown[]) => unknown };
    const load = Module._load;
    const { WorkspaceIndex } = (() => {
        Module._load = (id, ...args) => id === 'vscode' ? vscode : load(id, ...args);
        try {
            return require('../src/workspaceIndex') as typeof import('../src/workspaceIndex');
        } finally {
            Module._load = load;
        }
    })();

    await t.test('3001 файл: работает последний класс, после сохранения читается только он', async () => {
        for (let i = 0; i < 3000; i++) sources.set('app/File' + i + '.php', '<?php class File' + i + ' {}');
        const target = 'app/User.php';
        sources.set(target, '<?php namespace App; class User extends Model {}\nfunction oldName() {}');
        const index = new WorkspaceIndex(folder);
        assert.ok(await index.ready());
        assert.equal(index.uniqueClass('User')?.fqcn, 'App\\User');
        assert.ok(index.eloquent.models.has('app\\user'));
        assert.deepEqual([...index.functions.values()].flat().map(fn => fn.name), ['oldName']);
        assert.equal(reads.length, 3001);
        reads.length = 0;
        sources.set(target, '<?php namespace App; class Customer {}\nfunction newName() {}');
        index.invalidate(uri(target));
        index.invalidate(uri(target));
        index.invalidate(uri('storage/cache.php'));
        assert.ok(await index.ready());
        assert.deepEqual(reads, [target]);
        assert.equal(scans, 1);
        assert.equal(index.uniqueClass('User'), undefined);
        assert.equal(index.eloquent.models.size, 0);
        assert.equal(index.classes.get('app\\customer')?.name, 'Customer');
        assert.deepEqual([...index.functions.values()].flat().map(fn => fn.name), ['newName']);
        sources.delete(target);
        index.invalidate(uri(target), true);
        assert.ok(await index.ready());
        assert.deepEqual(reads, [target]);
        assert.equal(index.uniqueClass('Customer'), undefined);
        assert.equal(index.functions.size, 0);
        assert.equal(index.classes.size, 3000);
    });

    await t.test('сохранение во время обновления не возвращает устаревшие символы', async () => {
        sources.clear();
        const index = new WorkspaceIndex(folder);
        await index.ready();
        const file = uri('new.php');
        sources.set('new.php', '<?php class Before {}');
        index.invalidate(file);
        afterRead = () => {
            afterRead = () => {};
            sources.set('new.php', '<?php class After {}');
            index.invalidate(file);
        };
        const first = index.ready();
        assert.equal(await first, false);
        assert.ok(await index.ready());
        assert.equal(index.uniqueClass('Before'), undefined);
        assert.equal(index.uniqueClass('After')?.name, 'After');
    });

    await t.test('корневой индекс пропускает вложенное приложение и восстанавливает оставшееся объявление', async () => {
        sources.clear();
        fs.mkdirSync(path.join(root, 'backend'));
        fs.writeFileSync(path.join(root, 'backend/artisan'), '');
        sources.set('backend/Only.php', '<?php class Only {}');
        sources.set('original.php', '<?php class User extends Model { public function original() {} }');
        sources.set('copy.php', '<?php class User {}');
        const index = new WorkspaceIndex(folder);
        await index.ready();
        assert.equal(index.uniqueClass('Only'), undefined);
        assert.equal(index.eloquent.models.size, 0);
        sources.delete('copy.php');
        index.invalidate(uri('copy.php'));
        await index.ready();
        assert.equal(index.uniqueClass('User')?.methods[0].name, 'original');
        assert.ok(index.eloquent.models.has('user'));
    });

    await t.test('миграции применяются по имени, правки и удаление не требуют перечитывать остальные', async () => {
        sources.clear();
        const create = 'database/migrations/001_create.php';
        const update = 'database/migrations/002_update.php';
        sources.set(update, "<?php Schema::table('users', function ($t) { $t->renameColumn('name','title'); });");
        sources.set(create, "<?php Schema::create('users', function ($t) { $t->string('name'); });");
        const index = new WorkspaceIndex(folder);
        await index.ready();
        const columns = () => [...index.eloquent.columns.get('users')!];
        assert.deepEqual(columns(), ['title']);
        reads.length = 0;
        sources.set(create, "<?php Schema::create('users', function ($t) { $t->id(); $t->string('name'); });");
        index.invalidate(uri(create));
        await index.ready();
        assert.deepEqual(columns(), ['id', 'title']);
        assert.deepEqual(reads, [create]);
        sources.delete(update);
        index.invalidate(uri(update), true);
        await index.ready();
        assert.deepEqual(columns(), ['id', 'name']);
    });
});
