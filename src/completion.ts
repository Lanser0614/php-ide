import * as vscode from 'vscode';
import { ClassKind, ClassSymbol, FunctionSymbol, indexPhpFile } from './phpIndexer';

interface WorkspaceIndex {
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

async function buildWorkspaceIndex(): Promise<WorkspaceIndex> {
    const index: WorkspaceIndex = { classes: new Map(), byShortName: new Map(), functions: [] };
    const uris = await vscode.workspace.findFiles(
        '**/*.php',
        '**/{vendor,node_modules,.git,storage,out,dist}/**',
        3000,
    );
    const decoder = new TextDecoder('utf-8');
    for (const uri of uris) {
        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            addFileToIndex(index, decoder.decode(bytes));
        } catch {
            // пропускаем нечитаемые файлы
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

function parseUseMap(content: string): Map<string, string> {
    const map = new Map<string, string>();
    const useRegex = /^\s*use\s+(?!function\b|const\b)([^;]+);/gm;
    let match: RegExpExecArray | null;
    while ((match = useRegex.exec(content)) !== null) {
        for (const rawPart of match[1].split(',')) {
            const part = rawPart.trim();
            const asMatch = part.match(
                /^([\\A-Za-z0-9_\x80-\xff]+)\s+as\s+([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)$/i,
            );
            const fqcnRaw = (asMatch ? asMatch[1] : part).replace(/^\\+/, '');
            if (!fqcnRaw) {
                continue;
            }
            const segments = fqcnRaw.split('\\');
            const alias = asMatch ? asMatch[2] : segments[segments.length - 1];
            map.set(alias.toLowerCase(), fqcnRaw);
        }
    }
    return map;
}

function currentNamespace(content: string): string {
    const match = content.match(/^\s*namespace\s+([^;{]+);/m);
    return match ? match[1].trim().replace(/^\\+/, '') : '';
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
    const lookup = (fqcn: string): ClassSymbol | undefined =>
        index.classes.get(fqcn.replace(/^\\+/, '').toLowerCase());

    if (type.startsWith('\\')) {
        return lookup(type);
    }

    // Точное совпадение FQCN, если имя уже полное.
    const exact = lookup(type);
    if (exact) {
        return exact;
    }

    const uses = parseUseMap(content);
    const segments = type.split('\\');
    const aliasTarget = uses.get(segments[0].toLowerCase());
    if (aliasTarget) {
        return lookup([aliasTarget, ...segments.slice(1)].join('\\'));
    }

    const namespace = currentNamespace(content);
    if (namespace) {
        const inNamespace = lookup(`${namespace}\\${type}`);
        if (inNamespace) {
            return inNamespace;
        }
    }

    if (segments.length === 1) {
        const candidates = index.byShortName.get(segments[0].toLowerCase()) ?? [];
        if (candidates.length > 0) {
            return candidates[0];
        }
    }
    return undefined;
}

function resolveInherited(name: string, from: ClassSymbol, index: WorkspaceIndex): ClassSymbol | undefined {
    const clean = name.replace(/^\\+/, '');
    if (name.startsWith('\\')) {
        return index.classes.get(clean.toLowerCase());
    }
    const inNamespace = index.classes.get(
        (from.namespace ? `${from.namespace}\\${clean}` : clean).toLowerCase(),
    );
    if (inNamespace) {
        return inNamespace;
    }
    const exact = index.classes.get(clean.toLowerCase());
    if (exact) {
        return exact;
    }
    return index.byShortName.get(clean.toLowerCase())?.[0];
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
    const namespace = currentNamespace(content);
    const fqcn = namespace ? `${namespace}\\${name}` : name;
    return index.classes.get(fqcn.toLowerCase());
}

class BuiltinPhpCompletionProvider implements vscode.CompletionItemProvider {
    private index: WorkspaceIndex | undefined;
    private building: Promise<WorkspaceIndex> | undefined;

    invalidate(): void {
        this.index = undefined;
    }

    private async getIndex(token: vscode.CancellationToken): Promise<WorkspaceIndex | undefined> {
        if (this.index) {
            return this.index;
        }
        if (!this.building) {
            this.building = buildWorkspaceIndex().then((built) => {
                this.index = built;
                this.building = undefined;
                return built;
            });
        }
        const built = await this.building;
        return token.isCancellationRequested ? undefined : built;
    }

    async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        token: vscode.CancellationToken,
    ): Promise<vscode.CompletionItem[] | undefined> {
        if (document.languageId !== 'php') {
            return undefined;
        }
        const index = await this.getIndex(token);
        if (!index) {
            return undefined;
        }
        const content = document.getText();
        const before = content.slice(0, document.offsetAt(position));

        // 1. $var->... / $var?->...
        const arrow = before.match(
            /\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)\s*(?:\?->|->)\s*([A-Za-z0-9_\x80-\xff]*)$/,
        );
        if (arrow) {
            const typeName = resolveVariableType(before, arrow[1]);
            const cls = typeName ? resolveClassName(typeName, content, index) : undefined;
            return cls ? this.memberItems(cls, index, false) : undefined;
        }

        // 2. ClassName::... / self::... / static::... / parent::...
        const staticAccess = before.match(
            /([\\A-Za-z_\x80-\xff][\\A-Za-z0-9_\x80-\xff]*)::\s*([A-Za-z0-9_\x80-\xff]*)$/,
        );
        if (staticAccess) {
            const rawName = staticAccess[1];
            const lower = rawName.toLowerCase();
            if (lower === 'self' || lower === 'static' || lower === 'parent') {
                const current = enclosingClass(before, index, content);
                if (!current) {
                    return undefined;
                }
                if (lower === 'parent') {
                    const parent = current.extends
                        ? resolveInherited(current.extends, current, index)
                        : undefined;
                    return parent ? this.memberItems(parent, index, true) : undefined;
                }
                return this.memberItems(current, index, true);
            }
            const cls = resolveClassName(rawName, content, index);
            return cls ? this.memberItems(cls, index, true) : undefined;
        }

        // 3. Имена классов и функций.
        return this.symbolItems(index, before);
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
                const item = new vscode.CompletionItem(property.name, vscode.CompletionItemKind.Field);
                item.insertText = property.name;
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
                const parent = resolveInherited(symbol.extends, symbol, index);
                if (parent) {
                    visit(parent, depth + 1);
                }
            }
        };

        visit(cls, 0);
        return items.slice(0, MAX_ITEMS);
    }

    private symbolItems(index: WorkspaceIndex, before: string): vscode.CompletionItem[] {
        const wordMatch = before.match(/([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)$/);
        const prefix = (wordMatch ? wordMatch[1] : '').toLowerCase();
        const items: vscode.CompletionItem[] = [];

        for (const cls of index.classes.values()) {
            if (prefix && !cls.name.toLowerCase().startsWith(prefix)) {
                continue;
            }
            const item = new vscode.CompletionItem(cls.name, CLASS_KIND_MAP[cls.kind]);
            item.insertText = cls.name;
            item.detail = cls.fqcn;
            item.sortText = `0_${cls.name}`;
            items.push(item);
            if (items.length >= MAX_ITEMS) {
                return items;
            }
        }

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

/**
 * Встроенный fallback-autocomplete (без phpactor): классы, функции,
 * методы/свойства после -> и Class::. Работает по regex-индексу воркспейса.
 */
export function registerBuiltinCompletion(): vscode.Disposable {
    const provider = new BuiltinPhpCompletionProvider();
    const selector: vscode.DocumentSelector = { scheme: 'file', language: 'php' };
    return vscode.Disposable.from(
        vscode.languages.registerCompletionItemProvider(selector, provider, '>', ':', '\\'),
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.languageId === 'php') {
                provider.invalidate();
            }
        }),
        vscode.workspace.onDidCreateFiles(() => provider.invalidate()),
        vscode.workspace.onDidDeleteFiles(() => provider.invalidate()),
        vscode.workspace.onDidRenameFiles(() => provider.invalidate()),
    );
}
