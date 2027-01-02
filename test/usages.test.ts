import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type * as vscode from 'vscode';
import { phpDeclarationNames } from '../src/phpText';

test('Ctrl+клик: ссылки только на именах объявлений PHP', () => {
    const php = [
        '<div>class Html</div><?php',
        'use function App\\helper; use const App\\KEY;',
        'interface Store { public function save(); }',
        'trait Helper {} enum Mode: string { case Edit = "function fake()"; }',
        'final class Order implements Store {',
        '    public const string LABEL = "class Example";',
        '    public ?Store $parent;',
        '    public function __construct(private readonly int $count) {}',
        '    public function &save() { return $this->parent->save(); }',
        '}',
        'function handle(Order $order) { $order->save(); }',
        '// class Comment {}',
        '$anon = new class extends Order {}; $name = Order::class;',
        'handle(new Order()); functionality(); switch ($x) { case VALUE: break; }',
    ].join('\n');
    const results = phpDeclarationNames(php);
    assert.deepEqual(results.map(item => item.name),
        ['Store', 'save', 'Helper', 'Mode', 'Edit', 'Order', 'LABEL', '$parent', '__construct', '$count', 'save', 'handle']);
    for (const { name, start } of results) assert.equal(php.slice(start, start + name.length), name);
});

test('Использования: клик по ссылке, переход к строке, отмена и обычная навигация', async () => {
    class Position {
        constructor(readonly line: number, readonly character: number) {}
        translate(_line: number, n: number) { return new Position(this.line, this.character + n); }
        compareTo(other: Position) { return this.line - other.line || this.character - other.character; }
    }
    class Range {
        constructor(readonly start: Position, readonly end: Position) {}
        contains(p: Position) { return this.start.compareTo(p) <= 0 && this.end.compareTo(p) >= 0; }
        intersection(other: Range) { return this.contains(other.start) || other.contains(this.start); }
    }
    const text = '<?php function save() {}';
    const uri = { scheme: 'file', fsPath: '/app/Test.php', toString: () => 'file:///app/Test.php' };
    const doc = {
        uri, version: 1,
        positionAt: (offset: number) => new Position(0, offset),
        offsetAt: (p: Position) => p.character,
        getText: (range?: Range) => range ? text.slice(range.start.character, range.end.character) : text,
    };
    const position = doc.positionAt(text.indexOf('save'));
    const editor = { document: doc, selection: { active: position } };
    const reference = { uri, range: new Range(new Position(4, 0), new Position(4, 4)) };
    const commands = new Map<string, (...args: unknown[]) => Promise<void>>();
    let links!: vscode.DocumentLinkProvider;
    let searches = 0;
    let enabled = true;
    let opened: Range | undefined;
    const calls: string[] = [];
    let results = [reference, reference];
    let messages = 0;
    const warnings: string[] = [];
    let reads = 0;
    let readFile = async () => new TextEncoder().encode(source);
    const source = Array.from({ length: 21 }, (_, line) => '    $user->save(' + line + ');  ').join('\r\n');
    const textDocuments: unknown[] = [];
    const tree = { message: '', dispose() {} };
    let provider!: vscode.TreeDataProvider<vscode.Location>;
    let updates = 0;
    let duringSearch = () => {};
    const document = doc as unknown as vscode.TextDocument;
    const at = position as unknown as vscode.Position;
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const api = {
        Range,
        DocumentLink: class { constructor(public range: Range, public target: unknown) {} },
        Uri: { from: (parts: unknown) => parts },
        Disposable: class { static from() { return { dispose() {} }; } },
        EventEmitter: class { event = () => {}; fire() { updates++; } },
        TreeItem: class { constructor(public label: string) {} },
        MarkdownString: class { appendCodeblock(code: string, language: string) { return { code, language }; } },
        languages: {
            registerDocumentLinkProvider(_: unknown, provider: vscode.DocumentLinkProvider) { links = provider; },
        },
        workspace: {
            getConfiguration: () => ({ get: () => enabled }),
            asRelativePath: () => 'app/Test.php',
            textDocuments,
            fs: { readFile: () => { reads++; return readFile(); } },
            openTextDocument() { assert.fail('Код для подсказки читается без открытия документа'); },
        },
        window: {
            activeTextEditor: editor,
            showInformationMessage() { messages++; },
            showWarningMessage(text: string) { warnings.push(text); },
            createTreeView(_: string, options: { treeDataProvider: typeof provider }) { provider = options.treeDataProvider; return tree; },
            showTextDocument(_: unknown, options: { selection: Range }) { opened = options.selection; },
        },
        commands: {
            registerCommand: (id: string, fn: (...args: unknown[]) => Promise<void>) => commands.set(id, fn),
            async executeCommand(id: string) {
                calls.push(id);
                if (id === 'vscode.executeReferenceProvider') {
                    searches++;
                    duringSearch();
                    return [{ uri, range: new Range(position, position.translate(0, 4)) }, ...results];
                }
            },
        },
    };
    const Module = require('node:module') as { _load: (id: string, ...args: unknown[]) => unknown };
    const load = Module._load;
    const usages = (() => {
        Module._load = (id, ...args) => id === 'vscode' ? api : load(id, ...args);
        try { return require('../src/usages') as typeof import('../src/usages'); }
        finally { Module._load = load; }
    })();
    let hasServer = true;
    const subscription = usages.registerUsages(() => hasServer);
    const [link] = (await links.provideDocumentLinks(document, token))!;
    const click = () => commands.get(link.target!.path)!(...JSON.parse(link.target!.query));
    const definition = usages.definitionMiddleware.provideDefinition!;
    const target = reference as unknown as vscode.Location;
    assert.equal(searches, 0);
    assert.equal(await definition(document, at, token, () => target), target);
    const simultaneous = definition(document, at, token, async () => target);
    const request = click();
    assert.equal(await simultaneous, undefined);
    assert.equal(await definition(document, target.range.start, token, () => target), target);
    await request;
    assert.equal(searches, 1);
    assert.deepEqual(calls, ['editor.action.hideHover', 'vscode.executeReferenceProvider']);
    // Повторы одного места считаются одним использованием: переходим без списка и чтения файлов.
    assert.equal(updates, 0);
    assert.equal(reads, 0);
    assert.equal(await definition(document, at, token, () => target), target);
    assert.equal(opened, reference.range);

    opened = undefined;
    results = Array.from({ length: 11 }, (_, line) => ({
        uri, range: new Range(new Position(20 - line, 2), new Position(20 - line, 6)),
    }));
    results.push({ uri, range: new Range(new Position(20, 8), new Position(20, 12)) });
    calls.length = 0;
    await click();
    const rows = async () => (await provider.getChildren())!;
    const row = async (index: number) => provider.getTreeItem((await rows())[index]);
    const hover = async (index: number) => (await provider.resolveTreeItem!(await row(index), (await rows())[index], token))!.tooltip;
    assert.equal((await rows()).length, 12);
    assert.equal(tree.message, 'save · использований: 12');
    assert.deepEqual(calls, ['editor.action.hideHover', 'vscode.executeReferenceProvider', 'phpIde.usages.focus']);
    assert.equal((await row(0)).label, 'app/Test.php:11');
    assert.deepEqual([(await row(10)).label, (await row(11)).label], ['app/Test.php:21:3', 'app/Test.php:21:9']);
    assert.equal((await row(0)).tooltip, undefined, 'Иначе VS Code не запросит код при наведении');
    assert.deepEqual((await row(11)).command!.arguments, [uri, { selection: results[11].range }]);
    assert.equal(opened, undefined);

    // Файл читается только при наведении. Несохранённый текст открытого файла важнее диска.
    assert.equal(reads, 0);
    assert.deepEqual(await hover(11), { code: '$user->save(20);', language: 'php-ide-snippet' });
    assert.equal(reads, 1);
    textDocuments.push({ uri, getText: () => '\n'.repeat(20) + 'unsaved();' });
    assert.deepEqual(await hover(10), { code: 'unsaved();', language: 'php-ide-snippet' });
    assert.equal(reads, 1);
    textDocuments.length = 0;
    readFile = async () => { throw new Error('нет файла'); };
    assert.equal(await hover(0), 'Не удалось прочитать файл');

    results = [];
    await click();
    assert.equal(messages, 1);
    assert.equal(updates, 1);
    hasServer = false;
    await click();
    assert.equal(messages, 1);
    assert.match(warnings.join(), /^Не удалось найти использования save: Phpactor не запущен/);

    results = [reference];
    duringSearch = () => doc.version++;
    const count = searches;
    await click();
    await click();
    assert.equal(updates, 1);
    assert.equal(searches, count + 1);
    assert.equal(opened, undefined);
    enabled = false;
    assert.deepEqual(await links.provideDocumentLinks(document, token), []);
    subscription.dispose();
});

test('Код для подсказки: от строки использования до конца блока', () => {
    const { usageSnippet } = (() => {
        const Module = require('node:module') as { _load: (id: string, ...args: unknown[]) => unknown };
        const load = Module._load;
        Module._load = (id, ...args) => id === 'vscode' ? {} : load(id, ...args);
        try { return require('../src/usagesView') as typeof import('../src/usagesView'); }
        finally { Module._load = load; }
    })();
    const code = [
        'class A', '{', '    public function one(): void', '    {', '        $a->save([', '            1,', '        ]);', '',
        '        return;', '    }', '', '    public function two(): void', '    {', '    }', '}',
    ].join('\r\n');
    assert.equal(usageSnippet(code, 4), '$a->save([\n    1,\n]);\n\nreturn;');
    assert.equal(usageSnippet(code, 0).split('\n').length, 10);
    assert.equal(usageSnippet('x'.repeat(400), 0), 'x'.repeat(300) + '…');
    assert.equal(usageSnippet(code, 99), '');
});

test('Ctrl+клик: $class instanceof и $enum as не становятся объявлениями', () => {
    const php = '<?php use Lib\\Enum as Base; function run($class) { if ($class instanceof Foo) {} foreach ($enum as $v) {} $a->class instanceof Foo; }';
    assert.deepEqual(phpDeclarationNames(php).map(item => item.name), ['run']);
});
