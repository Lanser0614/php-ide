import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { withVscode } from './withVscode';

test('Форматирование включается только в проекте с Pint', { skip: process.platform === 'win32' }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-format-'));
    const previous = process.env.PATH;
    t.after(() => {
        process.env.PATH = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    // Вместо php — скрипт, который записывает свои аргументы в последний из них, то есть в файл.
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'php'), '#!/bin/sh\nfor last; do :; done\nprintf "%s|%s" "$1" "$2" > "$last"\n', { mode: 0o755 });
    process.env.PATH = bin + path.delimiter + previous;

    const root = path.join(dir, 'app');
    fs.mkdirSync(root);
    let provider!: vscode.DocumentFormattingEditProvider;
    const messages: string[] = [];
    const formatter = withVscode({
        Disposable: { from() {} }, Range: class {}, TextEdit: { replace: (_: unknown, text: string) => text },
        commands: { registerCommand() {} },
        languages: { registerDocumentFormattingEditProvider: (_: unknown, value: typeof provider) => { provider = value; } },
        window: { setStatusBarMessage: (text: string) => messages.push(text) },
        workspace: {
            getConfiguration: () => ({ get: () => '' }),
            getWorkspaceFolder: () => ({ uri: { scheme: 'file', fsPath: root } }),
        },
    }, () => require('../src/formatter') as typeof import('../src/formatter'));
    formatter.registerFormatter({ extensionPath: '/ide' } as vscode.ExtensionContext);
    const format = () => provider.provideDocumentFormattingEdits({
        uri: { scheme: 'file', fsPath: path.join(root, 'A.php') }, getText: () => '<?php', positionAt: () => 0,
    } as never, {} as never, { isCancellationRequested: false } as never);

    assert.deepEqual(await format(), []);
    assert.deepEqual(await format(), []);
    assert.equal(messages.length, 1, 'Сообщение показываем один раз на проект');
    assert.match(messages[0], /нет pint\.json/);

    // Pint проекта без pint.json работает со своими правилами, а не с правилами расширения.
    const local = path.join(root, 'vendor/bin/pint');
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, '');
    assert.deepEqual(await format(), [local + '|--no-interaction']);
    fs.rmSync(local);
    fs.writeFileSync(path.join(root, 'pint.json'), '{}');
    assert.deepEqual(await format(), ['/ide/bin/pint.phar|--config=' + path.join(root, 'pint.json')]);
});
