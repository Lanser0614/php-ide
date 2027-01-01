import * as vscode from 'vscode';
import * as fs from 'node:fs';
import { PhpClassDecl, PhpClassKind, detectPhpClass } from './classIcon';
import { isIconThemeActive, registerIconThemeSync } from './iconThemeSync';

const KIND_BADGE: Record<PhpClassKind, string> = {
    class: 'C',
    interface: 'I',
    trait: 'T',
    enum: 'E',
};

const KIND_COLOR: Record<PhpClassKind, string> = {
    class: '#86985D',
    interface: '#86985D',
    trait: '#86985D',
    enum: '#C77DBB',
};

const MAX_SIZE = 512 * 1024;

class ClassFileDecorationProvider implements vscode.FileDecorationProvider {
    private readonly emitter = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
    readonly onDidChangeFileDecorations = this.emitter.event;
    private readonly cache = new Map<string, { mtime: number; decl: PhpClassDecl | null }>();

    refresh(): void {
        this.cache.clear();
        this.emitter.fire(undefined);
    }

    async provideFileDecoration(uri: vscode.Uri): Promise<vscode.FileDecoration | undefined> {
        // С темой «PHP IDE Icons» вид класса уже показывает сама иконка.
        if (isIconThemeActive() || uri.scheme !== 'file' || !uri.fsPath.endsWith('.php')) {
            return undefined;
        }
        let stat: fs.Stats;
        try {
            stat = fs.statSync(uri.fsPath);
        } catch {
            return undefined;
        }
        const cached = this.cache.get(uri.fsPath);
        if (cached && cached.mtime === stat.mtimeMs) {
            return cached.decl ? this.decoration(cached.decl) : undefined;
        }
        if (stat.size > MAX_SIZE) {
            this.cache.set(uri.fsPath, { mtime: stat.mtimeMs, decl: null });
            return undefined;
        }
        let text: string;
        try {
            text = fs.readFileSync(uri.fsPath, 'utf8');
        } catch {
            return undefined;
        }
        const decl = detectPhpClass(text);
        this.cache.set(uri.fsPath, { mtime: stat.mtimeMs, decl });
        return decl ? this.decoration(decl) : undefined;
    }

    private decoration(decl: PhpClassDecl): vscode.FileDecoration {
        return {
            badge: KIND_BADGE[decl.kind],
            tooltip: `PHP ${decl.kind} ${decl.name}`,
            color: new vscode.ThemeColor(KIND_COLOR[decl.kind]),
        };
    }
}

/**
 * Помечает PHP-файлы с классами/интерфейсами/трейтами/enum в проводнике
 * значком-бейджем (C / I / T / E) — аналог иконки класса в PhpStorm.
 */
export function registerClassFileDecorations(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new ClassFileDecorationProvider();
    return vscode.Disposable.from(
        registerIconThemeSync(context, () => provider.refresh()),
        vscode.window.registerFileDecorationProvider(provider),
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.languageId === 'php') {
                provider.refresh();
            }
        }),
        vscode.workspace.onDidCreateFiles(() => provider.refresh()),
        vscode.workspace.onDidDeleteFiles(() => provider.refresh()),
        vscode.workspace.onDidRenameFiles(() => provider.refresh()),
    );
}
