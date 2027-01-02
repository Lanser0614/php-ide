import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ClassSymbol, MethodSymbol, findMatchingBrace, indexPhpFile } from './phpIndexer';
import { maskPhp, phpNames } from './phpText';

export const BUILDER = 'Illuminate\\Database\\Eloquent\\Builder';
const MODEL = 'Illuminate\\Database\\Eloquent\\Model';
type Kind = 'model' | 'builder' | 'collection';
type Methods = Map<string, MethodSymbol>;
export interface LaravelApi {
    model: Methods;
    builder: Methods;
    collection: Methods;
}

// В monorepo Laravel и отдельных пакетах Illuminate расположение исходников разное.
const sources: Record<Kind, string[]> = {
    builder: ['Database/Eloquent/Builder', 'Database/Eloquent/Concerns/QueriesRelationships',
        'Database/Concerns/BuildsQueries', 'Database/Query/Builder', 'Database/Concerns/BuildsWhereDateClauses'],
    model: ['Database/Eloquent/Model', 'Database/Eloquent/Concerns/HasAttributes',
        'Database/Eloquent/Concerns/HasRelationships', 'Database/Eloquent/Concerns/HasTimestamps'],
    collection: ['Database/Eloquent/Collection', 'Collections/Collection', 'Collections/Traits/EnumeratesValues'],
};

export function sourcePaths(root: string, name: string): string[] {
    const [pkg, ...parts] = name.split('/');
    return [
        path.join(root, 'vendor/laravel/framework/src/Illuminate', name + '.php'),
        path.join(root, 'vendor/illuminate', pkg.toLowerCase(), parts.join('/') + '.php'),
    ];
}

export async function readSource(root: string, name: string): Promise<string | undefined> {
    for (const file of sourcePaths(root, name)) {
        try {
            return await fs.readFile(file, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    return undefined;
}

export async function loadLaravelApi(root: string): Promise<LaravelApi | undefined> {
    const builder = await readSource(root, sources.builder[0]);
    if (!builder) return undefined;
    const api: LaravelApi = { model: new Map(), builder: new Map(), collection: new Map() };
    for (const kind of Object.keys(sources) as Kind[]) {
        const files = await Promise.all(sources[kind].map(name =>
            name === sources.builder[0] ? builder : readSource(root, name)));
        for (const content of files) {
            if (!content) continue;
            for (const method of indexPhpFile(content).classes[0]?.methods ?? []) {
                const key = method.name.toLowerCase();
                if (method.visibility === 'public' && !key.startsWith('__') && !api[kind].has(key)) {
                    api[kind].set(key, method);
                }
            }
        }
    }
    return api;
}

export interface ModelInfo {
    symbol: ClassSymbol;
    table: string;
    fields: Set<string>;
    relations: Map<string, string>;
    scopes: Methods;
}

export interface EloquentIndex {
    models: Map<string, ModelInfo>;
    columns: Map<string, Set<string>>;
}

export function newEloquentIndex(): EloquentIndex {
    return { models: new Map(), columns: new Map() };
}

export interface MigrationChange {
    table: string;
    drop?: string[];
    add?: string[];
    reset?: boolean;
}

/** Храним операции, чтобы при правке ранней миграции повторить последующие без чтения файлов. */
export function migrationChanges(code: string): MigrationChange[] {
    const changes: MigrationChange[] = [];
    if (!code.includes('<?')) code = '<?php ' + code;
    let masked = maskPhp(code);
    const up = /\bfunction\s+up\s*\([^)]*\)[^{;]*\{/i.exec(masked);
    if (up) {
        const open = up.index + up[0].length - 1;
        const close = findMatchingBrace(masked, open);
        code = code.slice(open, close < 0 ? undefined : close);
        masked = masked.slice(open, close < 0 ? undefined : close);
    } else if (/\bfunction\s+down\s*\(/i.test(masked)) {
        return changes;
    }
    for (const m of code.matchAll(/\bSchema::(create|table|drop|dropIfExists)\s*\(\s*['"](\w+)['"]/g)) {
        if (!masked.startsWith('Schema', m.index)) continue;
        const [, operation, table] = m;
        if (operation !== 'table') changes.push({ table, reset: true });
        if (operation.startsWith('drop')) continue;
        const callback = /^[^{;]*\{/.exec(masked.slice(m.index));
        if (!callback) continue;
        const open = m.index + callback[0].length - 1;
        const close = findMatchingBrace(masked, open);
        const body = code.slice(open, close < 0 ? undefined : close);
        for (const field of body.matchAll(/\$\w+->(\w+)\s*\(([^)]*)\)/g)) {
            if (masked[open + field.index] !== '$') continue;
            const [, type, args] = field;
            const name = args.match(/^\s*['"](\w+)['"]/)?.[1];
            if (type === 'timestamps' || type === 'timestampsTz') {
                changes.push({ table, add: ['created_at', 'updated_at'] });
            } else if (type === 'id' || type === 'softDeletes') {
                changes.push({ table, add: [name ?? (type === 'id' ? 'id' : 'deleted_at')] });
            } else if (type === 'renameColumn' && name) {
                const next = args.match(/,\s*['"](\w+)['"]/)?.[1];
                if (next) changes.push({ table, drop: [name], add: [next] });
            } else if (type === 'dropColumn') {
                changes.push({ table, drop: [...args.matchAll(/['"](\w+)['"]/g)].map(item => item[1]) });
            } else if (name && !/^(index|unique|foreign|primary|drop\w*|rename\w*|fullText)$/.test(type)) {
                changes.push({ table, add: [name] });
            }
        }
    }
    return changes;
}

export function applyMigration(index: EloquentIndex, changes: MigrationChange[]): void {
    for (const { table, reset, drop, add } of changes) {
        if (reset) index.columns.delete(table);
        const columns = index.columns.get(table) ?? new Set<string>();
        for (const name of drop ?? []) columns.delete(name);
        for (const name of add ?? []) columns.add(name);
        if (columns.size) index.columns.set(table, columns);
    }
}

export function indexMigration(index: EloquentIndex, code: string): void {
    applyMigration(index, migrationChanges(code));
}

export function indexModel(index: EloquentIndex, symbol: ClassSymbol, content: string): void {
    if (!symbol.parentFqcn) return;
    const code = maskPhp(content);
    const names = phpNames(code);
    const snake = symbol.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const table = content.match(/\$table\s*=\s*['"](\w+)['"]/)?.[1] ??
        (snake.match(/[^aeiou]y$/) ? snake.slice(0, -1) + 'ies' : snake + (/(s|x|ch|sh)$/.test(snake) ? 'es' : 's'));
    const fields = new Set<string>();
    for (const p of content.matchAll(/@property(?:-read|-write)?\s+[^\n$]*\$(\w+)/g)) fields.add(p[1]);
    for (const list of content.matchAll(/(?:\$fillable\s*=\s*|#\[\s*Fillable\(\s*)\[([^\]]*)\]/g)) {
        for (const f of list[1].matchAll(/['"](\w+)['"]/g)) fields.add(f[1]);
    }
    for (const list of content.matchAll(/(?:\$casts\s*=\s*|function\s+casts\s*\([^{}]+\{\s*return\s*)\[([^\]]*)\]/g)) {
        for (const f of list[1].matchAll(/['"](\w+)['"]\s*=>/g)) fields.add(f[1]);
    }
    const scopes: Methods = new Map();
    const relations = new Map<string, string>();
    for (const m of code.matchAll(/(?:#\[\s*(?:[\\\w]+\\)?(Scope)\s*\]\s*)?(?:(?:protected|public|final)\s+)*function\s+(\w+)\s*\([^;{]*\)\s*(?::\s*[?\\\w|]+)?\s*\{([^}]*)/g)) {
        const [, annotated, name, body] = m;
        const scope = annotated ? name : name.match(/^scope([A-Z]\w*)$/)?.[1];
        if (scope) {
            const method = symbol.methods.find(item => item.name === name);
            if (!method) continue;
            const alias = scope[0].toLowerCase() + scope.slice(1);
            const signature = method.signature?.replace(/^\w+\([^,)]*,?\s*/, alias + '(').replace(/\s*:\s*void$/, '');
            scopes.set(alias.toLowerCase(), { ...method, name: alias, signature });
        }
        const related = body.match(/->(?:hasOne|hasMany|belongsTo|belongsToMany|hasManyThrough|hasOneThrough|morphOne|morphMany|morphToMany|morphedByMany)\s*\(\s*([\\\w]+)::class/);
        if (related) relations.set(name, names.resolve(related[1]).toLowerCase());
    }
    index.models.set(symbol.fqcn.toLowerCase(), { symbol, fields, scopes, table, relations });
}

function modelFor(index: EloquentIndex, name: string): ModelInfo | undefined {
    const model = index.models.get(name.toLowerCase());
    const visited = new Set<ModelInfo>();
    for (let current = model; current && !visited.has(current);) {
        visited.add(current);
        const parent = current.symbol.parentFqcn!.toLowerCase();
        if (parent === MODEL.toLowerCase()) return model;
        current = index.models.get(parent);
    }
    return undefined;
}

interface Chain {
    base: string;
    staticAccess: boolean;
    calls: string[];
}

// Идём от курсора к модели. Скобки внутри вызова (например, $request->user())
// относятся к его аргументам и не меняют тип результата предыдущего шага.
export function parseChain(input: string): Chain | undefined {
    const calls: string[] = [];
    let end = input.length;
    for (;;) {
        while (end && /\s/.test(input[end - 1])) end--;
        const staticAccess = input.endsWith('::', end);
        if (!staticAccess && !input.endsWith('->', end)) return;
        end -= input.endsWith('?->', end) ? 3 : 2;
        while (end && /\s/.test(input[end - 1])) end--;
        if (input[end - 1] !== ')') {
            const base = input.slice(0, end).match(/(\$?[\w\\]+)$/)?.[1];
            if (base) return { base, staticAccess, calls: calls.reverse() };
            return;
        }
        let depth = 1;
        for (end--; depth && end > 0;) {
            const ch = input[--end];
            if (ch === ')') depth++;
            if (ch === '(') depth--;
        }
        if (depth) return;
        const method = input.slice(0, end).match(/(\w+)\s*$/);
        if (!method) return;
        calls.push(method[1].toLowerCase());
        end -= method[0].length;
    }
}

export interface Suggestion {
    name: string;
    detail: string;
    summary?: string;
    field?: boolean;
}

const modelResults = new Set(['first', 'firstorfail', 'firstornew', 'firstorcreate', 'find', 'findorfail',
    'sole', 'create', 'updateorcreate', 'make', 'firstwhere']);
const collectionResults = new Set(['get', 'all', 'findmany']);
const fieldCalls = /^(?:where|orwhere|wherein|wherenull|wherenotnull|wherebetween|orderby|orderbydesc|groupby|select|pluck|sum|max|min|avg|value)$/;
const relationCalls = /^(?:with|withcount|wherehas|has|doesnthave|load|loadmissing|withwherehas)$/;

export function eloquentSuggestions(
    before: string, index: EloquentIndex, api: LaravelApi, variableType?: string,
): Suggestion[] | undefined {
    const arg = before.match(/(\w+)\s*\(\s*['"]([\w.]*)$/);
    const method = arg?.[1].toLowerCase();
    if (method && !fieldCalls.test(method) && !relationCalls.test(method)) return;
    const input = arg ? before.slice(0, arg.index) : before.replace(/\w+$/, '');
    const code = maskPhp(input);
    let chain = parseChain(code);
    if (!chain) return;
    if (chain.base.startsWith('$')) {
        // Сохраняем результат отдельного присваивания в текущей функции.
        const local = code.slice(code.lastIndexOf('function ') + 1);
        const assignment = new RegExp('\\$' + chain.base.slice(1) + '\\s*=\\s*([^;]+);', 'g');
        const expression = [...local.matchAll(assignment)].pop()?.[1];
        const previous = expression && parseChain(expression.trim() + '->');
        if (previous && previous.staticAccess) {
            chain = { ...previous, calls: previous.calls.concat(chain.calls) };
        }
    }
    const names = phpNames(code);
    const variable = chain.base.startsWith('$');
    if (variable ? chain.staticAccess : !chain.staticAccess) return;
    const base = variable ? variableType : chain.base;
    if (!base) return;
    let model = modelFor(index, names.resolve(base));
    if (!model) return;

    let kind: Kind = 'model';
    let isStatic = chain.staticAccess;
    for (const call of chain.calls) {
        if (kind === 'collection') {
            if (['first', 'last', 'find', 'sole'].includes(call)) kind = 'model';
            else if (!api.collection.has(call) || !['filter', 'values', 'unique', 'sortby', 'where'].includes(call)) return;
        } else if (call === 'query' || call === 'newquery') {
            kind = 'builder';
        } else if (kind === 'builder' || isStatic) {
            if (model.scopes.has(call)) kind = 'builder';
            else if (modelResults.has(call)) kind = 'model';
            else if (collectionResults.has(call)) kind = 'collection';
            else {
                const member = api.builder.get(call);
                if (!member || !/^(?:\$this|static|self|(?:.*\\)?Builder)(?:<|$)/.test(member.returns ?? '')) return;
                kind = 'builder';
            }
        } else return;
        isStatic = false;
    }

    if (arg && method) {
        if (kind === 'collection') return;
        if (relationCalls.test(method)) {
            for (const part of arg[2].split('.').slice(0, -1)) {
                const target = model.relations.get(part);
                if (!target) return;
                model = modelFor(index, target);
                if (!model) return;
            }
            const detail = model.symbol.name + ' · связь';
            return [...model.relations.keys()].map(name => ({ name, detail, field: true }));
        }
        const table = model.table;
        return [...new Set([...model.fields, ...(index.columns.get(table) ?? [])])]
            .map(name => ({ name, detail: table, field: true }));
    }

    const items = new Map<string, Suggestion>();
    function add(method: MethodSymbol, owner: string) {
        if (method.name.startsWith('__')) return;
        items.set(method.name.toLowerCase(), {
            name: method.name, detail: owner + ' · ' + (method.signature ?? method.name + '()'), summary: method.summary,
        });
    }
    if (kind === 'builder' || isStatic) {
        for (const m of api.builder.values()) add(m, 'Builder<' + model.symbol.name + '>');
        for (const m of model.scopes.values()) add(m, model.symbol.name);
    }
    if (kind === 'model') {
        for (const m of [...api.model.values(), ...model.symbol.methods]) {
            if (m.static === isStatic && m.visibility === 'public') add(m, model.symbol.name);
        }
        if (!isStatic) {
            for (const name of [...model.fields, ...(index.columns.get(model.table) ?? []), ...model.relations.keys()]) {
                if (!items.has(name.toLowerCase())) items.set(name, { name, detail: model.symbol.name, field: true });
            }
        }
    }
    if (kind === 'collection') {
        for (const m of api.collection.values()) add(m, 'Collection<' + model.symbol.name + '>');
    }
    return [...items.values()];
}
