import * as vscode from 'vscode';

const VIEW = 'phpIde.usages';
/** Язык из package.json: раскрашивает фрагмент PHP без открывающего тега. */
const SNIPPET_LANGUAGE = 'php-ide-snippet';
const MAX_LINES = 10;
const MAX_LENGTH = 300;

/** Строка использования и код после неё до конца блока, без общего отступа. */
export function usageSnippet(text: string, line: number): string {
    const lines = text.split(/\r\n|\r|\n/).slice(line, line + MAX_LINES).map(item => item.trimEnd());
    const indentOf = (item: string) => item.length - item.trimStart().length;
    const indent = indentOf(lines[0] ?? '');
    const end = lines.findIndex(item => item && indentOf(item) < indent);
    return lines.slice(0, end < 0 ? undefined : end).map(item => item.slice(indent))
        .map(item => item.length > MAX_LENGTH ? item.slice(0, MAX_LENGTH) + '…' : item)
        .join('\n').trimEnd();
}

async function readText(uri: vscode.Uri): Promise<string> {
    // В открытом файле могут быть несохранённые правки. Закрытый читаем без openTextDocument, чтобы не открывать его в LSP.
    const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
    return open?.getText() ?? new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
}

function usageItem(location: vscode.Location, index: number, locations: vscode.Location[]): vscode.TreeItem {
    const { uri, range } = location;
    const sameLine = (other?: vscode.Location) =>
        other?.uri.toString() === uri.toString() && other.range.start.line === range.start.line;
    const column = sameLine(locations[index - 1]) || sameLine(locations[index + 1])
        ? ':' + (range.start.character + 1) : '';
    const item = new vscode.TreeItem(vscode.workspace.asRelativePath(uri) + ':' + (range.start.line + 1) + column);
    item.command = { command: 'vscode.open', title: 'Открыть', arguments: [uri, { selection: range }] };
    return item;
}

/** Список в панели. В отличие от QuickPick, у его строк может быть подсказка с подсветкой кода. */
export class UsagesView implements vscode.TreeDataProvider<vscode.Location>, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changed.event;
    private items = new Map<vscode.Location, vscode.TreeItem>();
    private readonly tree = vscode.window.createTreeView(VIEW, { treeDataProvider: this });

    async show(name: string, locations: vscode.Location[]): Promise<void> {
        this.items = new Map(locations.map((location, index) => [location, usageItem(location, index, locations)]));
        this.tree.message = name + ' · использований: ' + locations.length;
        this.changed.fire();
        await vscode.commands.executeCommand(VIEW + '.focus');
    }

    getChildren(parent?: vscode.Location): vscode.Location[] {
        return parent ? [] : [...this.items.keys()];
    }

    getTreeItem(location: vscode.Location): vscode.TreeItem {
        return this.items.get(location)!;
    }

    /** VS Code вызывает при наведении, поэтому читаем только файл под мышью. */
    async resolveTreeItem(item: vscode.TreeItem, { uri, range }: vscode.Location): Promise<vscode.TreeItem> {
        try {
            const code = usageSnippet(await readText(uri), range.start.line);
            if (code) item.tooltip = new vscode.MarkdownString().appendCodeblock(code, SNIPPET_LANGUAGE);
        } catch {
            item.tooltip = 'Не удалось прочитать файл';
        }
        return item;
    }

    dispose(): void {
        this.tree.dispose();
        this.changed.dispose();
    }
}
