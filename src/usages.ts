import * as vscode from 'vscode';
import type { LanguageClientOptions } from 'vscode-languageclient/node';
import { phpDeclarationNames } from './phpText';

const SHOW = 'phpIde.showUsages';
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

function usageItems(locations: vscode.Location[]) {
    return locations.map((location, index) => {
        const { uri, range: { start } } = location;
        const sameLine = (other?: vscode.Location) =>
            other?.uri.toString() === uri.toString() && other.range.start.line === start.line;
        const column = sameLine(locations[index - 1]) || sameLine(locations[index + 1])
            ? ':' + (start.character + 1) : '';
        return { label: vscode.workspace.asRelativePath(uri) + ':' + (start.line + 1) + column, location };
    });
}

export function registerUsages(): vscode.Disposable {
    let current: vscode.CancellationTokenSource | undefined;
    const cancel = () => {
        current?.cancel();
        current = undefined;
    };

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
        cancel();
        const search = new vscode.CancellationTokenSource();
        current = search;
        const valid = () => current === search && vscode.window.activeTextEditor === editor
            && doc.version === entry.version && range.contains(editor.selection.active);
        try {
            // Общее окно hover также показывает документацию и исходники от других расширений.
            await vscode.commands.executeCommand('editor.action.hideHover');
            if (!valid()) return;
            const results = await vscode.commands.executeCommand<vscode.Location[]>(
                'vscode.executeReferenceProvider', doc.uri, position);
            click.pending = false;
            if (!valid()) return;
            const locations = usagesOnly(doc, range, results ?? []);
            if (!locations.length) {
                void vscode.window.showInformationMessage('Использований не найдено для ' + doc.getText(range) + '.');
                return;
            }
            const picked = await vscode.window.showQuickPick(usageItems(locations), {
                placeHolder: 'Использования ' + doc.getText(range) + ' · ' + locations.length,
            }, search.token);
            if (!picked || !valid()) return;
            await vscode.window.showTextDocument(picked.location.uri, { selection: picked.location.range });
        } catch (error) {
            if (valid()) void vscode.window.showWarningMessage('PHP IDE: ошибка поиска использований: ' + (error as Error).message);
        } finally {
            click.pending = false;
            if (current === search) current = undefined;
            search.dispose();
        }
    }

    return vscode.Disposable.from(
        vscode.languages.registerDocumentLinkProvider(selector, { provideDocumentLinks: documentLinks }),
        vscode.commands.registerCommand(SHOW, show),
        vscode.window.onDidChangeActiveTextEditor(cancel),
        vscode.workspace.onDidChangeTextDocument(event => {
            if (current && event.document === vscode.window.activeTextEditor?.document && event.contentChanges.length) cancel();
        }),
        new vscode.Disposable(cancel),
    );
}
