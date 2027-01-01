import { Suggestion, parseChain, readSource } from './eloquentCompletion';
import { MethodSymbol, indexPhpFile } from './phpIndexer';
import { maskPhp, phpNames } from './phpText';

/**
 * Laravel объявляет тип как интерфейс, а возвращает класс с дополнительными методами.
 * Второй и следующие классы — те, кому первый передаёт вызовы через __call.
 */
const IMPLEMENTATIONS: Record<string, string[]> = {
    'Auth\\Factory': ['Auth/AuthManager', 'Auth/SessionGuard'],
    'Auth\\Guard': ['Auth/SessionGuard'],
    'Auth\\StatefulGuard': ['Auth/SessionGuard'],
    'Cache\\Repository': ['Cache/Repository', 'Cache/RedisStore'],
    'Filesystem\\Cloud': ['Filesystem/FilesystemAdapter'],
    'Filesystem\\Filesystem': ['Filesystem/FilesystemAdapter'],
    'Foundation\\Application': ['Foundation/Application'],
    'Mail\\Mailer': ['Mail/Mailer'],
    'Pagination\\CursorPaginator': ['Pagination/CursorPaginator'],
    'Pagination\\LengthAwarePaginator': ['Pagination/LengthAwarePaginator'],
    'Pagination\\Paginator': ['Pagination/Paginator'],
    'Queue\\Queue': ['Queue/Queue'],
    'Routing\\ResponseFactory': ['Routing/ResponseFactory'],
    'Session\\Session': ['Session/Store'],
    'Translation\\Translator': ['Translation/Translator'],
    'Validation\\Validator': ['Validation/Validator'],
    'View\\Factory': ['View/Factory'],
    'View\\View': ['View/View'],
};

type Methods = Map<string, MethodSymbol>;

/** Публичные методы класса Illuminate вместе с родителями и трейтами. */
async function collect(root: string, name: string, methods: Methods, seen: Set<string>): Promise<void> {
    if (seen.has(name)) return;
    seen.add(name);
    // Трейты Illuminate\Support\Traits частично живут в отдельных пакетах.
    const content = await readSource(root, name)
        ?? await readSource(root, name.replace(/^Support\/Traits\/(Macroable|Conditionable)$/, '$1/Traits/$1'));
    if (!content) return;
    const symbol = indexPhpFile(content).classes[0];
    if (!symbol) return;
    for (const method of symbol.methods) {
        const key = method.name.toLowerCase();
        if (method.visibility === 'public' && !key.startsWith('__') && !methods.has(key)) methods.set(key, method);
    }
    const code = maskPhp(content);
    const body = code.indexOf('{', code.search(/\b(?:class|trait)\s+\w/));
    // `use` внутри класса подключает трейты, а не импортирует имена, поэтому разбираем части отдельно.
    const names = phpNames(code.slice(0, body));
    const parents = [...code.slice(body).matchAll(/^\s+use\s+([\w\\,\s]+)[;{]/gm)]
        .flatMap(match => match[1].split(',')).map(item => names.resolve(item.trim()));
    if (symbol.parentFqcn) parents.push(names.resolve(symbol.extends!));
    for (const parent of parents) {
        if (parent.startsWith('Illuminate\\')) {
            await collect(root, parent.slice('Illuminate\\'.length).replace(/\\/g, '/'), methods, seen);
        }
    }
}

/** Методы реализации для интерфейса Illuminate\Contracts\..., либо undefined, если он нам незнаком. */
export async function contractMethods(root: string, contract: string): Promise<Methods | undefined> {
    const classes = IMPLEMENTATIONS[contract.replace(/^\\?Illuminate\\Contracts\\/, '')];
    if (!classes) return undefined;
    const methods: Methods = new Map();
    const seen = new Set<string>();
    for (const name of classes) await collect(root, name, methods, seen);
    return methods;
}

const MISSING = /^Method "(\w+)" does not exist on interface "(Illuminate\\Contracts\\[\w\\]+)"/;

export function isContractDiagnostic(message: string): boolean {
    return MISSING.test(message);
}

/** true, если метода нет в интерфейсе Laravel, но он есть в классе, который реально возвращается. */
export async function isFalseContractError(root: string, message: string): Promise<boolean> {
    const match = message.match(MISSING);
    return Boolean(match && (await contractMethods(root, match[2]))?.has(match[1].toLowerCase()));
}

/** Подсказки после вызова фасада: Storage::disk('public')-> или $disk = Storage::disk('public'); $disk-> */
export async function contractSuggestions(root: string, before: string): Promise<Suggestion[] | undefined> {
    const code = maskPhp(before.replace(/\w+$/, ''));
    let chain = parseChain(code);
    if (chain?.base.startsWith('$') && !chain.calls.length) {
        const local = code.slice(code.lastIndexOf('function ') + 1);
        const assignment = new RegExp('\\$' + chain.base.slice(1) + '\\s*=\\s*([^;]+);', 'g');
        const expression = [...local.matchAll(assignment)].pop()?.[1];
        chain = expression ? parseChain(expression.trim() + '->') : undefined;
    }
    if (!chain?.staticAccess || chain.calls.length !== 1) return;
    const facade = phpNames(code).resolve(chain.base);
    if (!facade.startsWith('Illuminate\\Support\\Facades\\')) return;
    const source = await readSource(root, facade.slice('Illuminate\\'.length).replace(/\\/g, '/'));
    // Тип берём из PHPDoc установленной версии Laravel.
    const returns = source?.match(new RegExp('@method static (\\S+) ' + chain.calls[0] + '\\(', 'i'))?.[1];
    const items = new Map<string, Suggestion>();
    for (const type of returns?.split('|') ?? []) {
        for (const [key, method] of (await contractMethods(root, type)) ?? []) {
            if (!method.static) {
                items.set(key, { name: method.name, detail: method.signature ?? method.name + '()', summary: method.summary });
            }
        }
    }
    return items.size ? [...items.values()] : undefined;
}
