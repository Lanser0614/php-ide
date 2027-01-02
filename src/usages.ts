import * as vscode from 'vscode';
import type { LanguageClientOptions } from 'vscode-languageclient/node';
import { phpDeclarationNames } from './phpText';

const SHOW = 'phpIde.showUsages';
const OPEN = 'phpIde.openUsage';
const MAX_ROWS = 8;
const selector = { language: 'php', scheme: 'file' };
const linked = new WeakMap<vscode.TextDocument, { id: number; version: number; ranges: vscode.Range[] }>();
let documentId = 0;

function enabled(document: vscode.TextDocument): boolean {
    return vscode.workspace.getConfiguration('phpIde', document).get('usages.ctrlClick', true)
        && vscode.workspace.getConfiguration('editor', document).get('links', true);
}

/** При Ctrl+клике VS Code одновременно открывает ссылку и запрашивает определение.
 * Пропускаем только конкурирующий переход. F12 и запросы при наведении остаются у LSP. */
const clicks = new WeakMap<vscode.TextDocument, { range: vscode.Range; pending: boolean }>();
export const definitionMiddleware: NonNullable<LanguageClientOptions['middleware']> = {
    async provideDefinition(document, position, token, next) {
        const before = clicks.get(document);
        if (before?.pending && before.range.contains(position)) return;
        const result = await next(document, position, token);
        const after = clicks.get(document);
        if (after !== before && after?.range.contains(position)) return;
        return result;
    },
};

function documentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
    if (!enabled(document)) return [];
    const previous = linked.get(document);
    const id = previous?.version === document.version ? previous.id : ++documentId;
    const links = phpDeclarationNames(document.getText()).map(({ start, name }, index) => {
        const range = new vscode.Range(document.positionAt(start), document.positionAt(start + name.length));
        const target = vscode.Uri.from({
            scheme: 'command', path: SHOW, query: JSON.stringify([id, index]),
        });
        const link = new vscode.DocumentLink(range, target);
        link.tooltip = 'Показать использования ' + name;
        return link;
    });
    linked.set(document, { id, version: document.version, ranges: links.map(link => link.range) });
    return links;
}

function usagesOnly(document: vscode.TextDocument, word: vscode.Range, locations: vscode.Location[]): vscode.Location[] {
    const seen = new Set<string>();
    return locations.filter(({ uri, range }) => {
        if (uri.scheme !== 'file') return false;
        if (uri.toString() === document.uri.toString() && range.intersection(word)) return false;
        const id = uri.toString() + ':' + range.start.line + ':' + range.start.character;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    }).sort((a, b) => a.uri.fsPath.localeCompare(b.uri.fsPath) || a.range.start.compareTo(b.range.start));
}

async function popup(name: string, locations: vscode.Location[], request: number): Promise<vscode.MarkdownString> {
    const text = new vscode.MarkdownString('', true);
    text.isTrusted = { enabledCommands: [OPEN] };
    const action = (index: number) => 'command:' + OPEN + '?' + encodeURIComponent(JSON.stringify([request, index]));
    text.appendMarkdown('$(references) **' + name + '** · Использований: **' + locations.length + '**\n\n');
    if (!locations.length) {
        return text.appendText('Использований не найдено. Для поиска в проекте нужен PHP-сервер с поддержкой ссылок, например Phpactor.');
    }
    // Не открываем весь проект для предпросмотра. Полный список доступен в Peek.
    const previews = new Map<string, Thenable<vscode.TextDocument>>();
    const rows = await Promise.all(locations.slice(0, MAX_ROWS).map(async ({ uri, range }) => {
        try {
            if (!previews.has(uri.toString())) previews.set(uri.toString(), vscode.workspace.openTextDocument(uri));
            const doc = await previews.get(uri.toString())!;
            return doc.lineAt(range.start.line).text.trim().replace(/\s+/g, ' ').slice(0, 96);
        } catch {
            return '';
        }
    }));
    for (const [i, line] of rows.entries()) {
        const { uri, range } = locations[i];
        text.appendMarkdown('[$(file-code) ');
        text.appendText(vscode.workspace.asRelativePath(uri) + ':' + (range.start.line + 1));
        text.appendMarkdown('](' + action(i) + ')  ');
        if (line) text.appendText(line);
        text.appendMarkdown('\n\n');
    }
    return text.appendMarkdown('[$(list-tree) Все результаты с предпросмотром](' + action(-1) + ')');
}

interface Search {
    id: number;
    editor: vscode.TextEditor;
    version: number;
    range: vscode.Range;
    locations: vscode.Location[];
    hover?: vscode.Hover;
}

export function registerUsages(): vscode.Disposable {
    let current: Search | undefined;
    let serial = 0;
    const valid = (search: Search) => current === search && vscode.window.activeTextEditor === search.editor
        && search.editor.document.version === search.version && search.range.contains(search.editor.selection.active);

    async function show(id: number, index: number): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        const doc = editor?.document;
        if (!editor || !doc || !Number.isInteger(index) || !enabled(doc)) return;
        const entry = linked.get(doc);
        if (!entry || entry.id !== id || entry.version !== doc.version) return;
        const range = entry.ranges[index];
        if (!range) return;
        const click = { range, pending: true };
        clicks.set(doc, click);
        const position = range.start.translate(0, doc.getText(range).startsWith('$') ? 1 : 0);
        if (!range.contains(editor.selection.active)) editor.selection = new vscode.Selection(position, position);
        const search: Search = { id: ++serial, editor, version: doc.version, range, locations: [] };
        current = search;
        try {
            const results = await vscode.commands.executeCommand<vscode.Location[]>(
                'vscode.executeReferenceProvider', doc.uri, position);
            if (!valid(search)) return;
            search.locations = usagesOnly(doc, range, results ?? []);
            const content = await popup(doc.getText(range), search.locations, search.id);
            if (!valid(search)) return;
            await vscode.commands.executeCommand('editor.action.hideHover');
            if (!valid(search)) return;
            search.hover = new vscode.Hover(content, range);
            await vscode.commands.executeCommand('editor.action.showHover', { focus: true });
        } catch (error) {
            if (valid(search)) void vscode.window.showWarningMessage('PHP IDE: ошибка поиска использований: ' + (error as Error).message);
        } finally {
            click.pending = false;
        }
    }

    async function open(id: number, index: number): Promise<void> {
        const search = current;
        if (!search || search.id !== id || !valid(search) || !Number.isInteger(index)) return;
        if (index === -1) {
            await vscode.commands.executeCommand('editor.action.showReferences',
                search.editor.document.uri, search.range.start, search.locations);
        } else {
            const result = search.locations[index];
            if (result) await vscode.window.showTextDocument(result.uri, { selection: result.range });
        }
    }

    return vscode.Disposable.from(
        vscode.languages.registerDocumentLinkProvider(selector, { provideDocumentLinks: documentLinks }),
        vscode.languages.registerHoverProvider(selector, {
            provideHover(document, position) {
                if (!current?.hover || current.editor.document !== document ||
                    !current.range.contains(position) || !valid(current)) return;
                // Одноразовая выдача: обычное наведение не должно снова показывать результаты.
                const result = current.hover;
                current.hover = undefined;
                return result;
            },
        }),
        vscode.commands.registerCommand(SHOW, show),
        vscode.commands.registerCommand(OPEN, open),
        vscode.window.onDidChangeActiveTextEditor(() => { current = undefined; }),
    );
}
