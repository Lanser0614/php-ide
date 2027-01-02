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
    const lists: vscode.QuickPickItem[][] = [];
    const calls: string[] = [];
    let results = [reference, reference];
    let selected: number | undefined = 0;
    let messages = 0;
    let changed!: (event: unknown) => void;
    let duringPick = () => {};
    let duringSearch = () => {};
    const document = doc as unknown as vscode.TextDocument;
    const at = position as unknown as vscode.Position;
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const api = {
        Range,
        DocumentLink: class { constructor(public range: Range, public target: unknown) {} },
        Uri: { from: (parts: unknown) => parts },
        Disposable: class { static from() { return { dispose() {} }; } },
        CancellationTokenSource: class {
            token = { isCancellationRequested: false };
            cancel() { this.token.isCancellationRequested = true; }
            dispose() {}
        },
        languages: {
            registerDocumentLinkProvider(_: unknown, provider: vscode.DocumentLinkProvider) { links = provider; },
        },
        workspace: {
            getConfiguration: () => ({ get: () => enabled }),
            asRelativePath: () => 'app/Test.php',
            onDidChangeTextDocument(handler: typeof changed) { changed = handler; },
            openTextDocument() { assert.fail('Отображение списка не должно загружать исходники'); },
        },
        window: {
            activeTextEditor: editor, onDidChangeActiveTextEditor() {},
            showInformationMessage() { messages++; },
            async showQuickPick(items: vscode.QuickPickItem[], _: unknown, token: vscode.CancellationToken) {
                lists.push(items);
                duringPick();
                return token.isCancellationRequested || selected === undefined ? undefined : items[selected];
            },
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
    const subscription = usages.registerUsages();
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
    assert.deepEqual(lists.map(items => items.map(item => item.label)), [['app/Test.php:5']]);
    assert.equal(lists[0][0].description, undefined);
    assert.equal(lists[0][0].detail, undefined);
    assert.equal(await definition(document, at, token, () => target), target);
    assert.equal(opened, reference.range);

    opened = undefined;
    results = Array.from({ length: 11 }, (_, line) => ({
        uri, range: new Range(new Position(20 - line, 2), new Position(20 - line, 6)),
    }));
    results.push({ uri, range: new Range(new Position(20, 8), new Position(20, 12)) });
    selected = undefined;
    await click();
    assert.equal(lists[1].length, 12);
    assert.equal(lists[1][0].label, 'app/Test.php:11');
    assert.deepEqual(lists[1].slice(-2).map(item => item.label), ['app/Test.php:21:3', 'app/Test.php:21:9']);
    assert.equal(opened, undefined);
    selected = 11;
    await click();
    assert.equal(opened, results[11].range);

    opened = undefined;
    duringPick = () => changed({ document: doc, contentChanges: [{}] });
    await click();
    assert.equal(opened, undefined);
    results = [];
    await click();
    assert.equal(messages, 1);
    assert.equal(lists.length, 4);

    results = [reference];
    duringSearch = () => doc.version++;
    const count = searches;
    await click();
    await click();
    assert.equal(lists.length, 4);
    assert.equal(searches, count + 1);
    assert.equal(opened, undefined);
    assert.ok(calls.every(id => id === 'editor.action.hideHover' || id === 'vscode.executeReferenceProvider'));
    enabled = false;
    assert.deepEqual(await links.provideDocumentLinks(document, token), []);
    subscription.dispose();
});
