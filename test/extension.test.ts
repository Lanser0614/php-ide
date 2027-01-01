import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CompletionItem, CompletionItemProvider, Uri } from 'vscode';
import type { LanguageClientOptions } from 'vscode-languageclient/node';

test('Расширение на изолированных папках с имитацией API редактора', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-workspace-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = (name: string) => ({ path: name, fsPath: name, scheme: 'file', toString: () => name });
    const folders = ['one', 'two'].map(name => ({ name, uri: file(path.join(dir, name)) }));
    const root = folders[0].uri.fsPath;
    const src = path.join(root, 'extra');
    const composer = { autoload: { 'psr-4': { 'App\\': ['src', 'extra'] } } };
    for (const folder of folders) {
        fs.mkdirSync(path.join(folder.uri.fsPath, 'extra'), { recursive: true });
        fs.writeFileSync(path.join(folder.uri.fsPath, 'composer.json'), JSON.stringify(composer));
    }
    fs.writeFileSync(path.join(src, 'Counter.php'), '<?php\nnamespace App;\nclass Counter {\npublic static int $count;\npublic function fromApp() {}\n}');
    fs.writeFileSync(path.join(src, 'Global.php'), '<?php\nclass Counter {public function globalOnly() {}}');
    fs.writeFileSync(path.join(folders[1].uri.fsPath, 'extra', 'Other.php'), '<?php\nclass Other {}');

    let create!: (uri: unknown) => Promise<void>;
    let provider!: CompletionItemProvider;
    let prompts: string[] = [];
    let duringDialog = () => {};
    let afterRead = () => {};
    const warnings: string[] = [];
    const started: LanguageClientOptions[] = [];
    let enabled = false;
    const noop = () => {};
    const vscode = {
        Uri: { file }, Position: class {}, Selection: class {}, Range: class {}, TextEdit: class {},
        CompletionItemKind: { Field: 4 }, CompletionItem: class { constructor(public label: string, public kind: number) {} },
        RelativePattern: class { constructor(public base: typeof folders[number]) {} },
        Disposable: { from: () => ({ dispose: noop }) },
        commands: { registerCommand: (id: string, handler: typeof create) => { if (id === 'phpIde.createClass') create = handler; }, executeCommand: noop },
        languages: {
            registerCompletionItemProvider: (_: unknown, value: CompletionItemProvider) => { provider = value; },
            registerDefinitionProvider: () => ({ dispose: noop }),
            registerCodeLensProvider: () => ({ dispose: noop }),
            registerDocumentFormattingEditProvider: () => ({ dispose: noop }),
            registerDocumentSemanticTokensProvider: () => ({ dispose: noop }),
        },
        EventEmitter: class { event = noop; fire = noop; },
        ThemeColor: class {},
        workspace: {
            workspaceFolders: folders,
            getConfiguration: () => ({ get: (key: string) => key.endsWith('.path') ? process.execPath :
                key === 'phpactor.enabled' && enabled }),
            getWorkspaceFolder: (uri: Uri) => folders.find(f => uri.fsPath.startsWith(f.uri.fsPath)),
            createFileSystemWatcher: () => ({ onDidCreate: noop, onDidChange: noop, onDidDelete: noop }),
            onDidChangeConfiguration: noop, onDidChangeWorkspaceFolders: noop, onDidSaveTextDocument: noop, onDidCreateFiles: noop, onDidDeleteFiles: noop, onDidRenameFiles: noop,
            openTextDocument: async (uri: Uri) => uri,
            findFiles: async (pattern: { base: typeof folders[number] }) => {
                const folder = path.join(pattern.base.uri.fsPath, 'extra');
                return fs.readdirSync(folder).map(name => file(path.join(folder, name)));
            },
            fs: { readFile: async (uri: Uri) => {
                const bytes = fs.readFileSync(uri.fsPath);
                afterRead();
                return bytes;
            } },
        },
        window: {
            showInputBox: async () => prompts.shift(),
            showQuickPick: async () => { duringDialog(); return { label: 'class' }; },
            showTextDocument: async () => ({ revealRange: noop }),
            showInformationMessage: noop, showWarningMessage: (message: string) => { warnings.push(message); },
            createOutputChannel: () => ({ appendLine: noop }),
            registerFileDecorationProvider: () => ({ dispose: noop }), registerWebviewViewProvider: () => ({ dispose: noop }),
        },
    };
    class FakeClient {
        constructor(_id: string, _name: string, _server: unknown, options: LanguageClientOptions) {
            started.push(options);
        }
        onDidChangeState() {}
        async start() {}
        async stop() {}
    }
    // Подменяем только внешние модули на время загрузки CommonJS-расширения.
    const Module = require('node:module') as { _load: (id: string, ...args: unknown[]) => unknown };
    const load = Module._load;
    const extension = (() => {
        Module._load = (id, ...args) => id === 'vscode' ? vscode :
            id === 'vscode-languageclient/node' ? { LanguageClient: FakeClient } : load(id, ...args);
        try {
            return require('../src/extension') as typeof import('../src/extension');
        } finally {
            Module._load = load;
        }
    })();
    const context = { subscriptions: [], extensionPath: dir } as unknown as import('vscode').ExtensionContext;
    extension.activate(context);
    const suggest = async (code: string, folder = root) => {
        const text = '<?php\n' + code;
        const result = await provider.provideCompletionItems({
            languageId: 'php', uri: file(path.join(folder, 'use.php')), getText: () => text, offsetAt: () => text.length,
        } as unknown as import('vscode').TextDocument, { translate: noop } as unknown as import('vscode').Position,
        { isCancellationRequested: false } as import('vscode').CancellationToken, {} as import('vscode').CompletionContext);
        return (result as CompletionItem[] | undefined)?.map(item => item.insertText ?? item.label);
    };

    await t.test('файл, появившийся во время диалога, остаётся целым', async () => {
        const target = path.join(src, 'Existing.php');
        prompts = ['Existing', '', ''];
        duringDialog = () => fs.writeFileSync(target, 'keep');
        await create(file(src));
        duringDialog = noop;
        assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
        assert.equal(warnings.length, 1);
    });
    await t.test('приоритет use, статическое свойство и независимые индексы', async () => {
        assert.deepEqual(await suggest('use App\\Counter;\n$c = new Counter(); $c->'), ['fromApp']);
        assert.deepEqual(await suggest('use App\\Counter;\nCounter::'), ['$count']);
        assert.deepEqual(await suggest('use App\\Counter;\nCounter::$co'), ['$count']);
        assert.deepEqual(await suggest('new Oth'), []);
        assert.deepEqual(await suggest('new Oth', folders[1].uri.fsPath), ['Other']);
    });
    await t.test('команда немедленно обновляет уже построенный индекс', async () => {
        assert.deepEqual(await suggest('new Inv'), []);
        prompts = ['Invoice', '\\Exception', ''];
        await create(file(src));
        assert.match(fs.readFileSync(path.join(src, 'Invoice.php'), 'utf8'), /class Invoice extends \\Exception/);
        assert.deepEqual(await suggest('new Inv'), ['Invoice']);
    });
    await t.test('устаревшая сборка индекса не затирает новую', async () => {
        const p = provider as import('../src/completion').BuiltinPhpCompletionProvider;
        p.invalidate(file(src) as Uri);
        afterRead = () => {
            afterRead = noop;
            fs.writeFileSync(path.join(src, 'Latest.php'), '<?php\nclass Latest {}');
            p.invalidate(file(src) as Uri);
        };
        assert.equal(await suggest('new Lat'), undefined);
        assert.deepEqual(await suggest('new Lat'), ['Latest']);
    });
    await t.test('селекторы клиентов ограничены собственными папками, диагностика не фильтруется', async () => {
        enabled = true;
        const lsp = require('../src/lsp') as typeof import('../src/lsp');
        await lsp.startLanguageServers(context, provider as import('../src/completion').BuiltinPhpCompletionProvider);
        assert.equal(started.length, 2);
        for (const [i, opts] of started.entries()) {
            assert.deepEqual(opts.documentSelector, [{ scheme: 'file', pattern: folders[i].uri.fsPath.split(path.sep).join('/') + '/**/*.php' }]);
        }
        const diagnostics = [{ source: 'phpactor', message: 'Method "typo" does not exist' }];
        let sent: unknown;
        started[0].middleware!.handleDiagnostics!(file(src) as Uri, diagnostics as import('vscode').Diagnostic[],
            (_, values) => { sent = values; });
        assert.equal(sent, diagnostics);

        const adapter = path.join(root, 'vendor/laravel/framework/src/Illuminate/Filesystem/FilesystemAdapter.php');
        fs.mkdirSync(path.dirname(adapter), { recursive: true });
        fs.writeFileSync(adapter, '<?php\nclass FilesystemAdapter { public function download() {} }');
        const contract = ['download', 'downlod'].map(name => ({ source: 'phpactor',
            message: `Method "${name}" does not exist on interface "Illuminate\\Contracts\\Filesystem\\Filesystem"` }));
        const received = await new Promise(resolve => started[0].middleware!.handleDiagnostics!(
            file(src) as Uri, contract as import('vscode').Diagnostic[], (_, values) => resolve(values)));
        assert.deepEqual(received, [contract[1]]);
    });
    await t.test('Phpactor и дополнение Eloquent сохраняют родные подсказки без дублей', async () => {
        const builderDir = path.join(root, 'vendor/laravel/framework/src/Illuminate/Database/Eloquent');
        fs.mkdirSync(builderDir, { recursive: true });
        const builder = path.join(builderDir, 'Builder.php');
        fs.writeFileSync(builder, '<?php\nclass Builder { public function where() {} public function with() {} }');
        fs.writeFileSync(path.join(src, 'Order.php'), '<?php\nnamespace App;\nclass Order extends \\Illuminate\\Database\\Eloquent\\Model {}');
        const p = provider as import('../src/completion').BuiltinPhpCompletionProvider;
        p.invalidate(file(builder) as Uri);
        p.invalidate(file(src) as Uri);
        const code = 'use App\\Order;\nOrder::query()->';
        assert.deepEqual(await suggest(code), ['where', 'with']);
        const text = '<?php\n' + code;
        const doc = { languageId: 'php', uri: file(path.join(root, 'index.php')), getText: () => text, offsetAt: () => text.length };
        const native = { label: 'where()', detail: 'native' };
        const result = await started[0].middleware!.provideCompletionItem!(
            doc as unknown as import('vscode').TextDocument, {} as import('vscode').Position,
            {} as import('vscode').CompletionContext, {} as import('vscode').CancellationToken,
            () => [native, { label: 'macro' }],
        );
        assert.ok(Array.isArray(result));
        assert.deepEqual(result.map(item => item.label), ['where()', 'macro', 'with']);
        assert.equal(result[0], native);
        assert.equal(await suggest(code), undefined);
        assert.deepEqual(await suggest('new Oth', folders[1].uri.fsPath), ['Other']);
    });
    await extension.deactivate();
});
