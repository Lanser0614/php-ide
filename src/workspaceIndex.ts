import * as path from 'node:path';
import * as vscode from 'vscode';
import { ClassSymbol, FunctionSymbol, indexPhpFile } from './phpIndexer';
import { MigrationChange, ModelInfo, applyMigration, indexModel, migrationChanges, newEloquentIndex } from './eloquentCompletion';
import { phpProjectFor } from './laravelProject';

const EXCLUDED = ['vendor', 'node_modules', '.git', 'storage', 'out', 'dist'];
const BATCH_SIZE = 16;

interface FileChange {
    uri: vscode.Uri;
    deleted: boolean;
}

interface Definition {
    symbol: ClassSymbol;
    model?: ModelInfo;
}

/** Один индекс на приложение. Изменения из watcher и onDidSave объединяются по URI. */
export class WorkspaceIndex {
    readonly eloquent = newEloquentIndex();
    readonly classes = new Map<string, ClassSymbol>();
    readonly functions = new Map<string, FunctionSymbol[]>();
    private readonly files = new Map<string, Definition[]>();
    private readonly byShortName = new Map<string, Definition[]>();
    private readonly migrations = new Map<string, MigrationChange[]>();
    private readonly pending = new Map<string, FileChange>();
    private loading?: Promise<void>;

    constructor(private readonly folder: vscode.WorkspaceFolder) {}

    invalidate(uri: vscode.Uri, deleted = false): void {
        const parts = path.relative(this.folder.uri.fsPath, uri.fsPath).split(path.sep);
        if (!parts.some(part => EXCLUDED.includes(part))) this.pending.set(uri.toString(), { uri, deleted });
    }

    /** Чтения выполняются последовательно. Запрос, устаревший во время чтения, пропускаем. */
    async ready(): Promise<boolean> {
        if (!this.loading) {
            this.loading = this.scan();
        } else if (this.pending.size) {
            const changes = [...this.pending.values()];
            this.pending.clear();
            this.loading = this.loading.then(() => this.read(changes));
        }
        const loading = this.loading;
        await loading;
        return this.loading === loading && this.pending.size === 0;
    }

    private async scan(): Promise<void> {
        const uris = await vscode.workspace.findFiles(
            new vscode.RelativePattern(this.folder, '**/*.php'), '**/{' + EXCLUDED.join(',') + '}/**');
        await this.read(uris.map(uri => ({ uri, deleted: false })));
    }

    private async read(changes: FileChange[]): Promise<void> {
        const decoder = new TextDecoder('utf-8');
        let migrationsChanged = false;
        // В корневой папке могут быть другие приложения и отдельные папки workspace.
        const directories = new Map<string, boolean>();
        for (let offset = 0; offset < changes.length; offset += BATCH_SIZE) {
            const batch = changes.slice(offset, offset + BATCH_SIZE).filter(({ uri }) => {
                const dir = path.dirname(uri.fsPath);
                if (!directories.has(dir)) {
                    directories.set(dir, phpProjectFor(uri)?.uri.fsPath === this.folder.uri.fsPath);
                }
                return directories.get(dir);
            });
            const results = await Promise.allSettled(batch.map(({ uri, deleted }) =>
                deleted ? undefined : vscode.workspace.fs.readFile(uri)));
            for (const [i, result] of results.entries()) {
                const { uri } = batch[i];
                if (result.status === 'rejected' && !['FileNotFound', 'ENOENT'].includes(result.reason?.code)) {
                    // Временная ошибка чтения не должна удалять символы из последней успешной версии.
                    console.warn('PHP IDE: ошибка чтения файла при индексации', result.reason?.code);
                    continue;
                }
                const id = uri.toString();
                this.remove(id);
                const content = result.status === 'fulfilled' && result.value ? decoder.decode(result.value) : undefined;
                if (uri.path.includes('/database/migrations/')) {
                    migrationsChanged = true;
                    if (content === undefined) this.migrations.delete(uri.path);
                    else this.migrations.set(uri.path, migrationChanges(content));
                }
                if (content !== undefined) this.add(id, content);
            }
        }
        if (migrationsChanged) {
            this.eloquent.columns.clear();
            const paths = [...this.migrations.keys()].sort((a, b) =>
                path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
            for (const file of paths) applyMigration(this.eloquent, this.migrations.get(file)!);
        }
    }

    private add(id: string, content: string): void {
        const file = indexPhpFile(content);
        if (file.functions.length) this.functions.set(id, file.functions);
        if (!file.classes.length) return;
        const definitions: Definition[] = [];
        for (const symbol of file.classes) {
            const key = symbol.fqcn.toLowerCase();
            const short = symbol.name.toLowerCase();
            this.classes.set(key, symbol);
            this.eloquent.models.delete(key);
            indexModel(this.eloquent, symbol, content);
            const definition = { symbol, model: this.eloquent.models.get(key) };
            definitions.push(definition);
            const list = this.byShortName.get(short) ?? [];
            list.push(definition);
            this.byShortName.set(short, list);
        }
        this.files.set(id, definitions);
    }

    private remove(id: string): void {
        this.functions.delete(id);
        for (const definition of this.files.get(id) ?? []) {
            const { symbol } = definition;
            const key = symbol.fqcn.toLowerCase();
            const short = symbol.name.toLowerCase();
            const rest = this.byShortName.get(short)!.filter(item => item !== definition);
            if (rest.length) this.byShortName.set(short, rest);
            else this.byShortName.delete(short);
            if (this.classes.get(key) !== symbol) continue;
            // Если удалили одно из двух объявлений, возвращаем оставшееся.
            const previous = [...rest].reverse().find(item => item.symbol.fqcn.toLowerCase() === key);
            if (previous) this.classes.set(key, previous.symbol);
            else this.classes.delete(key);
            if (previous?.model) this.eloquent.models.set(key, previous.model);
            else this.eloquent.models.delete(key);
        }
        this.files.delete(id);
    }

    uniqueClass(short: string): ClassSymbol | undefined {
        const list = this.byShortName.get(short.toLowerCase());
        if (!list?.length) return;
        const key = list[0].symbol.fqcn.toLowerCase();
        if (list.every(item => item.symbol.fqcn.toLowerCase() === key)) return this.classes.get(key);
    }
}
