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
    class Markdown {
        value = '';
        appendMarkdown(text: string) { this.value += text; return this; }
        appendText(text: string) { return this.appendMarkdown(text); }
    }
    const text = '<?php function save() {}';
    const uri = { scheme: 'file', fsPath: '/app/Test.php', toString: () => 'file:///app/Test.php' };
    const doc = {
        uri, version: 1,
        positionAt: (offset: number) => new Position(0, offset),
        offsetAt: (p: Position) => p.character,
        getText: (range?: Range) => range ? text.slice(range.start.character, range.end.character) : text,
        lineAt: () => ({ text: 'save();' }),
    };
    const position = doc.positionAt(text.indexOf('save'));
    const editor = { document: doc, selection: { active: position } };
    const reference = { uri, range: new Range(new Position(4, 0), new Position(4, 4)) };
    const commands = new Map<string, (...args: unknown[]) => Promise<void>>();
    let links!: vscode.DocumentLinkProvider;
    let hover!: vscode.HoverProvider;
    let searches = 0;
    let enabled = true;
    let opened: Range | undefined;
    let shown: string[] = [];
    let all: unknown;
    const document = doc as unknown as vscode.TextDocument;
    const at = position as unknown as vscode.Position;
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const api = {
        Range, MarkdownString: Markdown,
        DocumentLink: class { constructor(public range: Range, public target: unknown) {} },
        Hover: class { constructor(public contents: Markdown) {} },
        Uri: { from: (parts: unknown) => parts },
        Disposable: { from: () => ({ dispose() {} }) },
        languages: {
            registerDocumentLinkProvider(_: unknown, provider: vscode.DocumentLinkProvider) { links = provider; },
            registerHoverProvider(_: unknown, provider: vscode.HoverProvider) { hover = provider; },
        },
        workspace: {
            getConfiguration: () => ({ get: () => enabled }),
            asRelativePath: () => 'app/Test.php',
            openTextDocument: async () => doc,
        },
        window: {
            activeTextEditor: editor, onDidChangeActiveTextEditor() {},
            showTextDocument(_: unknown, options: { selection: Range }) { opened = options.selection; },
        },
        commands: {
            registerCommand: (id: string, fn: (...args: unknown[]) => Promise<void>) => commands.set(id, fn),
            async executeCommand(id: string, ...args: unknown[]) {
                if (id === 'vscode.executeReferenceProvider') {
                    searches++;
                    return [{ uri, range: new Range(position, position.translate(0, 4)) }, reference, reference];
                }
                if (id === 'editor.action.showHover') {
                    const result = await hover.provideHover(document, at, token);
                    shown.push((result?.contents as unknown as Markdown).value);
                }
                if (id === 'editor.action.showReferences') all = args[2];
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
    assert.equal(await hover.provideHover(document, at, token), undefined);
    assert.equal(searches, 0);
    assert.equal(await definition(document, at, token, () => target), target);
    const simultaneous = definition(document, at, token, async () => target);
    const request = click();
    assert.equal(await simultaneous, undefined);
    assert.equal(await definition(document, target.range.start, token, () => target), target);
    await request;
    assert.equal(searches, 1);
    assert.equal(shown.length, 1);
    assert.match(shown[0], /Использований: \*\*1\*\*/);
    assert.match(shown[0], /app\/Test.php:5/);
    assert.equal(await hover.provideHover(document, at, token), undefined);
    assert.equal(await definition(document, at, token, () => target), target);
    await commands.get('phpIde.openUsage')!(1, 0);
    assert.equal(opened, reference.range);
    await commands.get('phpIde.openUsage')!(1, -1);
    assert.deepEqual(all, [reference]);
    const stale = click();
    doc.version++;
    await stale;
    await click();
    assert.equal(shown.length, 1);
    assert.equal(searches, 2);
    enabled = false;
    assert.deepEqual(await links.provideDocumentLinks(document, token), []);
    subscription.dispose();
});
