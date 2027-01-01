import * as vscode from 'vscode';
import * as path from 'node:path';
import { ClassKind, ClassSymbol, FunctionSymbol, indexPhpFile } from './phpIndexer';
import { maskPhp, phpNames } from './phpText';
import {
    EloquentIndex, LaravelApi, eloquentSuggestions, indexMigration, indexModel, loadLaravelApi, newEloquentIndex,
} from './eloquentCompletion';
import { ClassNamePosition, classNamePosition, insertClass } from './classNames';
import { laravelProjectFor } from './laravelProject';
import { contractSuggestions } from './laravelContracts';

interface WorkspaceIndex {
    eloquent: EloquentIndex;
    classes: Map<string, ClassSymbol>;
    byShortName: Map<string, ClassSymbol[]>;
    functions: FunctionSymbol[];
}

const CLASS_KIND_MAP: Record<ClassKind, vscode.CompletionItemKind> = {
    class: vscode.CompletionItemKind.Class,
    interface: vscode.CompletionItemKind.Interface,
    trait: vscode.CompletionItemKind.Interface,
    enum: vscode.CompletionItemKind.Enum,
};

const BUILTIN_TYPES = new Set([
    'int', 'integer', 'string', 'bool', 'boolean', 'float', 'double', 'array', 'object',
    'mixed', 'callable', 'iterable', 'void', 'null', 'false', 'true', 'self', 'static',
    'parent', 'resource', 'never',
]);

const MAX_ITEMS = 500;

function addFileToIndex(index: WorkspaceIndex, content: string): void {
    const file = indexPhpFile(content);
    for (const cls of file.classes) {
        indexModel(index.eloquent, cls, content);
        const fqcnKey = cls.fqcn.toLowerCase();
        index.classes.set(fqcnKey, cls);
        const shortKey = cls.name.toLowerCase();
        const list = index.byShortName.get(shortKey) ?? [];
        if (!list.some((item) => item.fqcn.toLowerCase() === fqcnKey)) {
            list.push(cls);
        }
        index.byShortName.set(shortKey, list);
    }
    index.functions.push(...file.functions);
}

async function buildWorkspaceIndex(folder: vscode.WorkspaceFolder): Promise<WorkspaceIndex> {
    const index: WorkspaceIndex = { classes: new Map(), byShortName: new Map(), functions: [], eloquent: newEloquentIndex() };
    const uris = await vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, '**/*.php'),
        '**/{vendor,node_modules,.git,storage,out,dist}/**',
        3000,
    );
    const decoder = new TextDecoder('utf-8');
    for (let offset = 0; offset < uris.length; offset += 16) {
        const batch = uris.slice(offset, offset + 16).filter(uri =>
            vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === folder.uri.toString());
        const results = await Promise.allSettled(batch.map(uri => vscode.workspace.fs.readFile(uri)));
        for (const [i, result] of results.entries()) {
            if (result.status === 'rejected') continue;
            const content = decoder.decode(result.value);
            const uri = batch[i];
            if (uri.path.includes('/database/migrations/')) indexMigration(index.eloquent, content);
            addFileToIndex(index, content);
        }
    }
    return index;
}

function firstClassType(raw: string): string | undefined {
    for (const piece of raw.split('|')) {
        const type = piece.trim().replace(/^\?/, '');
        const bare = type.replace(/^\\+/, '');
        if (!bare || bare.includes('[]') || BUILTIN_TYPES.has(bare.toLowerCase())) {
            continue;
        }
        return type;
    }
    return undefined;
}

function resolveClassName(
    rawType: string,
    content: string,
    index: WorkspaceIndex,
): ClassSymbol | undefined {
    const type = firstClassType(rawType);
    if (!type) {
        return undefined;
    }
    const names = phpNames(maskPhp(content));
    const result = index.classes.get(names.resolve(type).toLowerCase());
    if (result || type.includes('\\') || names.imports.has(type.toLowerCase())) return result;
    const candidates = index.byShortName.get(type.toLowerCase());
    return candidates?.length === 1 ? candidates[0] : undefined;
}

function resolveInherited(from: ClassSymbol, index: WorkspaceIndex): ClassSymbol | undefined {
    return from.parentFqcn ? index.classes.get(from.parentFqcn.toLowerCase()) : undefined;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveVariableType(before: string, varName: string): string | undefined {
    const escaped = escapeRegExp(varName);

    // 1. @var Foo $var (берём самый поздний до курсора)
    const docRegex = new RegExp(
        `@var\\s+([?\\\\A-Za-z0-9_|\\[\\]\\x80-\\xff]+)\\s+\\$${escaped}\\b`,
        'g',
    );
    let found: string | undefined;
    let match: RegExpExecArray | null;
    while ((match = docRegex.exec(before)) !== null) {
        found = match[1];
    }
    if (found) {
        return found;
    }

    // 2. $var = new Foo(...)
    const newRegex = new RegExp(
        `\\$${escaped}\\s*=\\s*new\\s+([\\\\A-Za-z_][\\\\A-Za-z0-9_\\x80-\\xff]*)`,
        'g',
    );
    found = undefined;
    while ((match = newRegex.exec(before)) !== null) {
        found = match[1];
    }
    if (found) {
        return found;
    }

    // 3. Параметры функций/методов: function foo(Foo $var, ?Bar $b)
    const functionRegex = /function\s+&?\s*[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*\s*\(([^)]*)\)/g;
    const paramRegex = new RegExp(
        `^(?:(?:public|protected|private|readonly)\\s+)*([?\\\\A-Za-z_][\\\\A-Za-z0-9_|\\x80-\\xff]*)\\s+(?:(?:public|protected|private|readonly)\\s+)*\\$${escaped}\\b`,
    );
    let fnMatch: RegExpExecArray | null;
    while ((fnMatch = functionRegex.exec(before)) !== null) {
        for (const param of fnMatch[1].split(',')) {
            const paramMatch = param.trim().match(paramRegex);
            if (paramMatch) {
                found = paramMatch[1];
            }
        }
    }
    if (found) {
        return found;
    }

    // 4. catch (Foo $e)
    const catchRegex = new RegExp(
        `catch\\s*\\(\\s*([?\\\\A-Za-z_][\\\\A-Za-z0-9_\\x80-\\xff]*)\\s+\\$${escaped}\\b`,
    );
    const catchMatch = before.match(catchRegex);
    return catchMatch ? catchMatch[1] : undefined;
}

function enclosingClass(before: string, index: WorkspaceIndex, content: string): ClassSymbol | undefined {
    const matches = [
        ...before.matchAll(/(?:class|interface|trait|enum)\s+([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g),
    ];
    if (matches.length === 0) {
        return undefined;
    }
    const name = matches[matches.length - 1][1];
    const { namespace } = phpNames(maskPhp(content));
    const fqcn = namespace ? `${namespace}\\${name}` : name;
    return index.classes.get(fqcn.toLowerCase());
}

export class BuiltinPhpCompletionProvider implements vscode.CompletionItemProvider {
    readonly phpactor = new Set<string>();
    private readonly indexes = new Map<string, Promise<WorkspaceIndex>>();
    private readonly apis = new Map<string, Promise<LaravelApi | undefined>>();

    readonly invalidate = (uri: vscode.Uri): void => {
        const key = vscode.workspace.getWorkspaceFolder(uri)?.uri.toString();
        if (!key) return;
        if (/\/vendor\/(?:laravel\/framework|illuminate)\/|\/composer\.lock$/.test(uri.path)) {
            this.apis.clear();
        } else if (!uri.path.includes('/vendor/')) {
            this.indexes.delete(key);
        }
    };

    async provideCompletionItems(
        document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken,
        context: vscode.CompletionContext, fromPhpactor = false,
        /** Классы из индекса Phpactor, включая vendor: полные имена. */
        externalClasses?: (query: string) => Promise<string[]>,
    ): Promise<vscode.CompletionItem[] | undefined> {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        if (!folder || document.languageId !== 'php') return;
        const key = folder.uri.toString();
        const content = document.getText();
        const before = content.slice(0, document.offsetAt(position));
        const argument = /\w+\s*\(\s*['"][\w.]*$/.test(before);
        const member = /(?:->|::)\s*\w*$/.test(before);
        // Phpactor объединяет подсказки методов через middleware. Строковые
        // аргументы запрашиваются отдельно, в т.ч. при вводе кавычки.
        const className = argument || member ? undefined : classNamePosition(before);
        if (fromPhpactor ? !member && !className : this.phpactor.has(key) && !argument) return;
        if (!argument && ["'", '"', '.'].includes(context.triggerCharacter ?? '')) return;
        if (context.triggerCharacter === '$' && !/::\s*\$$/.test(before)) return;

        // В монорепозитории vendor лежит рядом с artisan, а не в корне окна.
        const laravelRoot = (laravelProjectFor(document.uri) ?? folder).uri.fsPath;
        let api: LaravelApi | undefined;
        if (argument || member) {
            let pending = this.apis.get(laravelRoot);
            if (!pending) {
                pending = loadLaravelApi(laravelRoot).catch((error: Error) => {
                    console.warn('PHP IDE: ' + error.message);
                    return undefined;
                });
                this.apis.set(laravelRoot, pending);
            }
            api = await pending;
        }
        if ((!api && (argument || (fromPhpactor && !className))) || token.isCancellationRequested) return;
        let building = this.indexes.get(key);
        if (!building) {
            building = buildWorkspaceIndex(folder);
            this.indexes.set(key, building);
            void building.catch(() => {
                if (this.indexes.get(key) === building) this.indexes.delete(key);
            });
        }
        const index = await building;
        if (token.isCancellationRequested || this.indexes.get(key) !== building) return;
        if (!fromPhpactor && !argument && this.phpactor.has(key)) return;
        if (api) {
            const variable = before.match(/\$(\w+)\s*\??->\s*\w*$/);
            const suggestions = eloquentSuggestions(before, index.eloquent, api,
                variable ? firstClassType(resolveVariableType(before, variable[1]) ?? '') : undefined)
                ?? (member ? await contractSuggestions(laravelRoot, before) : undefined);
            if (suggestions?.length) {
                return suggestions.map(value => {
                    const item = new vscode.CompletionItem(value.name,
                        value.field ? vscode.CompletionItemKind.Field : vscode.CompletionItemKind.Method);
                    item.detail = value.detail;
                    item.documentation = value.summary;
                    return item;
                });
            }
        }
        if (className) {
            // Phpactor ищет классы с учётом регистра: на `prod` он не предлагает Product.
            const external = className.kind !== 'declaration' && className.prefix.length > 2
                ? await externalClasses?.(className.prefix).catch(() => []) : undefined;
            if (token.isCancellationRequested) return;
            const classes = this.classItems(document, position, className, index, external ?? []);
            if (fromPhpactor || className.kind !== 'reference') return classes;
            return [...classes, ...this.functionItems(index, className.prefix)];
        }
        if (argument || fromPhpactor) return;
        // 1. $var->... / $var?->...
        const arrow = before.match(
            /\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)\s*(?:\?->|->)\s*([A-Za-z0-9_\x80-\xff]*)$/,
        );
        if (arrow) {
            if (arrow[1] === 'this') {
                const cls = enclosingClass(before, index, content);
                return cls && this.memberItems(cls, index, false);
            }
            const typeName = resolveVariableType(before, arrow[1]);
            const cls = typeName ? resolveClassName(typeName, content, index) : undefined;
            return cls ? this.memberItems(cls, index, false) : undefined;
        }

        // 2. ClassName::... / self::... / static::... / parent::...
        const staticAccess = before.match(
            /([\\A-Za-z_\x80-\xff][\\A-Za-z0-9_\x80-\xff]*)::\s*(\$?[A-Za-z0-9_\x80-\xff]*)$/,
        );
        if (staticAccess) {
            const staticItems = (cls: ClassSymbol) => {
                const items = this.memberItems(cls, index, true);
                if (!staticAccess[2].startsWith('$')) return items;
                const fields = items.filter(item => item.kind === vscode.CompletionItemKind.Field);
                const range = new vscode.Range(position.translate(0, -staticAccess[2].length), position);
                for (const field of fields) field.range = range;
                return fields;
            };
            const rawName = staticAccess[1];
            const lower = rawName.toLowerCase();
            if (lower === 'self' || lower === 'static' || lower === 'parent') {
                const current = enclosingClass(before, index, content);
                if (!current) {
                    return undefined;
                }
                if (lower === 'parent') {
                    const parent = current.extends
                        ? resolveInherited(current, index)
                        : undefined;
                    return parent ? staticItems(parent) : undefined;
                }
                return staticItems(current);
            }
            const cls = resolveClassName(rawName, content, index);
            return cls ? staticItems(cls) : undefined;
        }

        return undefined;
    }

    private memberItems(
        cls: ClassSymbol,
        index: WorkspaceIndex,
        staticOnly: boolean,
    ): vscode.CompletionItem[] {
        const items: vscode.CompletionItem[] = [];
        const seen = new Set<string>();

        const visit = (symbol: ClassSymbol, depth: number): void => {
            if (depth > 8) {
                return;
            }
            for (const method of symbol.methods) {
                if (staticOnly && !method.static) {
                    continue;
                }
                if (!staticOnly && method.static) {
                    continue;
                }
                const key = `m:${method.name.toLowerCase()}`;
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                const item = new vscode.CompletionItem(method.name, vscode.CompletionItemKind.Method);
                item.insertText = method.name;
                item.detail = `${symbol.name}::${method.name}()`;
                items.push(item);
            }
            for (const property of symbol.properties) {
                if (staticOnly !== property.static) {
                    continue;
                }
                const key = `p:${property.name.toLowerCase()}`;
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                const label = staticOnly ? '$' + property.name : property.name;
                const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Field);
                item.insertText = label;
                item.detail = `${symbol.name}::$${property.name}`;
                items.push(item);
            }
            if (staticOnly) {
                for (const constant of symbol.constants) {
                    const key = `c:${constant.toLowerCase()}`;
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);
                    const item = new vscode.CompletionItem(constant, vscode.CompletionItemKind.Constant);
                    item.insertText = constant;
                    item.detail = `${symbol.name}::${constant}`;
                    items.push(item);
                }
            }
            if (symbol.extends) {
                const parent = resolveInherited(symbol, index);
                if (parent) {
                    visit(parent, depth + 1);
                }
            }
        };

        visit(cls, 0);
        return items.slice(0, MAX_ITEMS);
    }

    private classItems(
        document: vscode.TextDocument, position: vscode.Position, { prefix, kind }: ClassNamePosition,
        index: WorkspaceIndex, external: string[],
    ): vscode.CompletionItem[] {
        if (kind === 'declaration') {
            // По PSR-4 имя класса совпадает с именем файла.
            const name = path.basename(document.uri.fsPath, '.php');
            if (!/^[A-Za-z_]\w*$/.test(name) || !name.toLowerCase().startsWith(prefix.toLowerCase())) return [];
            const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Class);
            item.detail = 'имя файла';
            item.preselect = true;
            item.sortText = '!' + name;
            return [item];
        }
        const content = document.getText();
        const found = new Map<string, { fqcn: string; kind: ClassKind; own: boolean }>();
        for (const cls of index.classes.values()) {
            found.set(cls.fqcn.toLowerCase(), { fqcn: cls.fqcn, kind: cls.kind, own: true });
        }
        for (const fqcn of external) {
            if (!found.has(fqcn.toLowerCase())) found.set(fqcn.toLowerCase(), { fqcn, kind: 'class', own: false });
        }
        const items: vscode.CompletionItem[] = [];
        for (const cls of found.values()) {
            const name = cls.fqcn.split('\\').pop()!;
            if (!name.toLowerCase().startsWith(prefix.toLowerCase())) continue;
            // Пространство имён видно в списке сразу: одинаковых имён вроде Collection много.
            const item = new vscode.CompletionItem({ label: name, description: cls.fqcn.split('\\').slice(0, -1).join('\\') }, CLASS_KIND_MAP[cls.kind]);
            const { text, use } = insertClass(content, cls.fqcn, kind, fqcn => index.classes.has(fqcn.toLowerCase()));
            item.insertText = text;
            if (use) {
                const at = new vscode.Position(use.line, 0);
                item.additionalTextEdits = [new vscode.TextEdit(new vscode.Range(at, at), use.text)];
            }
            item.detail = cls.fqcn;
            item.sortText = (cls.own ? '0_' : '1_') + name;
            items.push(item);
            if (items.length >= MAX_ITEMS) break;
        }
        return items;
    }

    private functionItems(index: WorkspaceIndex, word: string): vscode.CompletionItem[] {
        const prefix = word.toLowerCase();
        const items: vscode.CompletionItem[] = [];
        const seenFunctions = new Set<string>();
        for (const fn of index.functions) {
            const key = fn.fqcn.toLowerCase();
            if (seenFunctions.has(key)) {
                continue;
            }
            if (prefix && !fn.name.toLowerCase().startsWith(prefix)) {
                continue;
            }
            seenFunctions.add(key);
            const item = new vscode.CompletionItem(fn.name, vscode.CompletionItemKind.Function);
            item.insertText = fn.name;
            item.detail = `${fn.fqcn}()`;
            item.sortText = `1_${fn.name}`;
            items.push(item);
            if (items.length >= MAX_ITEMS) {
                return items;
            }
        }

        return items;
    }
}

export function registerBuiltinCompletion() {
    const provider = new BuiltinPhpCompletionProvider();
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{php,lock}');
    const subscription = vscode.Disposable.from(
        watcher,
        watcher.onDidCreate(provider.invalidate),
        watcher.onDidDelete(provider.invalidate),
        watcher.onDidChange(provider.invalidate),
        vscode.workspace.onDidSaveTextDocument(doc => {
            if (doc.languageId === 'php') provider.invalidate(doc.uri);
        }),
        vscode.languages.registerCompletionItemProvider(
            { scheme: 'file', language: 'php' }, provider, '>', ':', '\\', "'", '"', '.', '$',
        ),
    );
    return Object.assign(provider, { dispose: () => subscription.dispose() });
}
