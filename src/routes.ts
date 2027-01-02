import { CLASS_DECLARATION, maskAnonymousClasses, maskAttributes, maskPhp, phpNames } from './phpText';

export interface RouteLocation { file: string; line: number }

export interface LaravelRoute {
    methods: string[];
    /** Всегда с ведущим слэшем. */
    uri: string;
    name?: string;
    middleware: string[];
    /** FQCN контроллера; у замыканий отсутствует. */
    controller?: string;
    /** Метод контроллера; у однометодных контроллеров — __invoke. */
    method?: string;
    location?: RouteLocation;
}

const VERBS: Record<string, string[]> = {
    get: ['GET'], post: ['POST'], put: ['PUT'], patch: ['PATCH'], delete: ['DELETE'], options: ['OPTIONS'],
    any: ['ANY'], view: ['GET'], redirect: ['ANY'], permanentredirect: ['ANY'], match: [],
};
const RESOURCE: [string, string[], string, boolean][] = [
    // действие, методы, хвост URI, есть ли в apiResource
    ['index', ['GET'], '', true], ['create', ['GET'], '/create', false], ['store', ['POST'], '', true],
    ['show', ['GET'], '/{*}', true], ['edit', ['GET'], '/{*}/edit', false],
    ['update', ['PUT', 'PATCH'], '/{*}', true], ['destroy', ['DELETE'], '/{*}', true],
];
const STRING = /['"]([^'"]*)['"]/;

function joinUri(...parts: string[]): string {
    return '/' + parts.flatMap(part => part.split('/')).filter(Boolean).join('/');
}

function controllerAction(action: string): { controller?: string; method?: string } {
    if (!action || action === 'Closure' || action.includes('SerializableClosure')) return {};
    const [controller, method = '__invoke'] = action.replace(/^\\/, '').split('@');
    return { controller, method };
}

/** Разбирает `php artisan route:list --json`. Перед JSON могут идти предупреждения PHP. */
export function parseRouteList(output: string): LaravelRoute[] {
    const start = output.search(/\[\s*(?:\{\s*"|\]\s*$)/);
    if (start < 0) throw new Error(output.trim().slice(0, 300) || 'artisan не вернул список роутов');
    const rows = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1)) as {
        method: string; uri: string; name?: string | null; action: string; middleware?: string[] | string; path?: string | null;
    }[];
    return rows.map(row => {
        const methods = row.method.split('|').filter((verb, _, all) => verb !== 'HEAD' || !all.includes('GET'));
        const path = row.path?.match(/^(.+):(\d+)$/);
        return {
            methods: methods.length > 5 ? ['ANY'] : methods,
            uri: joinUri(row.uri),
            // Имя группы без имени самого роута («admin.») ничего не говорит.
            name: row.name && !row.name.endsWith('.') ? row.name : undefined,
            middleware: [row.middleware ?? []].flat().flatMap(item => item.split('\n')).filter(Boolean),
            ...controllerAction(row.action),
            location: path ? { file: path[1], line: Number(path[2]) - 1 } : undefined,
        };
    });
}

/** Позиция парной закрывающей скобки. Строки уже замаскированы. */
function closing(code: string, open: number): number {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
        if ('([{'.includes(code[i])) depth++;
        else if (')]}'.includes(code[i]) && --depth === 0) return i;
    }
    return code.length;
}

/** Единственное число для параметра ресурса. Упрощённый Str::singular: частые правила и исключения. */
export function singular(word: string): string {
    const rules: [RegExp, string][] = [
        [/(news|series|species|media|data|equipment|information|sheep)$/i, '$1'],
        [/people$/i, 'person'], [/children$/i, 'child'], [/(^|[-_]|wo)men$/i, '$1man'],
        [/(analy|diagno|parenthe|hypothe|progno|synop|cri)ses$/i, '$1sis'],
        [/(matr|append)ices$/i, '$1ix'], [/(vert|ind)ices$/i, '$1ex'], [/quizzes$/i, 'quiz'],
        [/(stat|camp|vir|bon|cens|(?:^|[-_])b)uses$/i, '$1us'], [/(alias|canvas|atlas)es$/i, '$1'],
        [/(ca|ni|avalan)ches$/i, '$1che'], [/(ss|sh|ch|x)es$/i, '$1'], [/(her|potat|tomat|ech)oes$/i, '$1o'],
        [/(mov|cook|zomb|brown|calor|(?:^|[-_])(?:p|t|d|l))ies$/i, '$1ie'], [/ies$/i, 'y'],
        [/(ss|sis|status|campus|virus|bonus|census|(?:^|[-_])bus|alias|canvas|atlas)$/i, '$1'], [/s$/i, ''],
    ];
    const rule = rules.find(([pattern]) => pattern.test(word));
    return rule ? word.replace(rule[0], rule[1]) : word;
}

const strings = (text: string) => [...text.matchAll(/['"]([^'"]+)['"]/g)].map(match => match[1]);

interface Attributes { prefix: string; name: string; middleware: string[]; controller?: string }

/**
 * Читает роуты из текста файла, не запуская PHP: группы, префиксы, resource.
 * Нужен, чтобы узнать строку роута (artisan её не сообщает) и как запасной список.
 */
export function scanRouteFile(file: string, source: string): LaravelRoute[] {
    const code = maskPhp(source);
    const names = phpNames(code);
    const lineAt = (offset: number) => source.slice(0, offset).split('\n').length - 1;
    const className = (text: string) => text.match(/([\w\\]+)::class/)?.[1];
    const resolve = (name: string | undefined) => name && names.resolve(name);

    /** Вызовы цепочки верхнего уровня: Route::prefix('a')->name('b')->get(...). */
    const chain = (from: number) => {
        const calls: { name: string; offset: number; args: string; argsAt: number }[] = [];
        const step = /\s*(?:::|->)\s*(\w+)\s*\(/y;
        step.lastIndex = from;
        for (let match; (match = step.exec(code));) {
            const open = step.lastIndex - 1;
            const end = closing(code, open);
            calls.push({
                name: match[1].toLowerCase(), offset: match.index + match[0].search(/\w/),
                args: source.slice(open + 1, end), argsAt: open + 1,
            });
            step.lastIndex = end + 1;
        }
        return { calls, end: step.lastIndex };
    };

    const routes: LaravelRoute[] = [];
    const groups: { start: number; end: number; attributes: Attributes }[] = [];

    for (const start of code.matchAll(/(?<![\w$>\\])(?:\\?[\w\\]*\bRoute(?=\s*::)|\$router(?=\s*->))/g)) {
        const { calls } = chain(start.index + start[0].length);
        const own: Attributes = { prefix: '', name: '', middleware: [] };
        for (const group of groups) {
            if (start.index > group.start && start.index < group.end) {
                own.prefix = joinUri(own.prefix, group.attributes.prefix);
                own.name += group.attributes.name;
                own.middleware.push(...group.attributes.middleware);
                own.controller = group.attributes.controller ?? own.controller;
            }
        }
        const local: Attributes = { prefix: '', name: '', middleware: [] };
        for (const call of calls) {
            const text = call.args.match(STRING)?.[1] ?? '';
            if (call.name === 'prefix') local.prefix = joinUri(text, local.prefix);
            if (call.name === 'name' || call.name === 'as') local.name += text;
            if (call.name === 'controller') local.controller = resolve(className(call.args));
            if (call.name === 'middleware') {
                local.middleware.push(...strings(call.args));
            }
        }

        const group = calls.find(call => call.name === 'group');
        if (group) {
            // Старый синтаксис: Route::group(['prefix' => 'v1', 'as' => 'v1.'], function () { ... }).
            const options = group.args.match(/^\s*(?:\[|array\()([\s\S]*?)[\])]\s*,\s*(?:static\s+)?(?:function|fn)\b/)?.[1] ?? '';
            const option = (key: string) => options.match(new RegExp(`['"]${key}['"]\\s*=>\\s*['"]([^'"]*)`))?.[1] ?? '';
            const middleware = options.match(/['"]middleware['"]\s*=>\s*(\[[^\]]*\]|array\([^)]*\)|['"][^'"]*['"])/)?.[1] ?? '';
            groups.push({
                start: group.argsAt, end: group.argsAt + group.args.length,
                attributes: {
                    ...local, prefix: joinUri(local.prefix, option('prefix')), name: local.name + option('as'),
                    middleware: [...local.middleware, ...strings(middleware)],
                },
            });
            continue;
        }

        const middleware = [...own.middleware, ...local.middleware];
        const index = calls.findIndex(call => call.name in VERBS || /^(?:api)?resources?$/.test(call.name));
        const call = calls[index];
        if (!call) continue;
        const location = { file, line: lineAt(call.offset) };

        if (!(call.name in VERBS)) {
            const filter = (name: string) => calls.slice(index + 1).find(item => item.name === name)
                ?.args.match(/['"]\w+['"]/g)?.map(item => item.slice(1, -1));
            const only = filter('only');
            const except = filter('except');
            for (const entry of call.args.matchAll(/['"]([^'"]+)['"]\s*(?:,|=>)\s*([\w\\]+)::class/g)) {
                // photos.comments -> photos/{photo}/comments/{comment}
                const parts = entry[1].split('.');
                const param = (part: string) => `{${singular(part.split('/').pop()!).replace(/-/g, '_')}}`;
                const base = parts.map((part, i) => i < parts.length - 1 ? `${part}/${param(part)}` : part).join('/');
                for (const [method, methods, tail, api] of RESOURCE) {
                    if ((call.name.startsWith('api') && !api) || (only && !only.includes(method)) || except?.includes(method)) continue;
                    routes.push({
                        methods, uri: joinUri(own.prefix, local.prefix, base, tail.replace('{*}', param(parts[parts.length - 1]))),
                        name: own.name + entry[1].replace(/\//g, '.') + '.' + method, middleware,
                        controller: resolve(entry[2]), method,
                        location: { file, line: lineAt(call.argsAt + entry.index) },
                    });
                }
            }
            continue;
        }

        let args = call.args;
        let methods = VERBS[call.name];
        if (call.name === 'match') {
            const verbs = args.match(/^\s*(?:\[([^\]]*)\]|(['"]\w+['"]))\s*,/);
            methods = [...(verbs?.[1] ?? verbs?.[2] ?? '').matchAll(/\w+/g)].map(match => match[0].toUpperCase());
            args = args.slice(verbs?.[0].length ?? 0);
        }
        const uri = args.match(/^\s*['"]([^'"]*)['"]\s*,?/);
        if (!uri) continue;
        const action = args.slice(uri[0].length);
        let target: { controller?: string; method?: string } = {};
        const pair = action.match(/^\s*(?:\[|array\()\s*([\w\\]+)::class\s*,\s*['"](\w+)['"]/);
        const text = action.match(/^\s*['"]([\w\\]+)(?:@(\w+))?['"]/);
        const invokable = action.match(/^\s*([\w\\]+)::class/);
        if (!['view', 'redirect', 'permanentredirect'].includes(call.name)) {
            if (pair) target = { controller: resolve(pair[1]), method: pair[2] };
            else if (invokable) target = { controller: resolve(invokable[1]), method: '__invoke' };
            else if (text?.[2]) target = { controller: text[1].includes('\\') ? text[1].replace(/^\\/, '') : 'App\\Http\\Controllers\\' + text[1], method: text[2] };
            else if (text) target = { controller: local.controller ?? own.controller, method: text[1] };
        }
        const name = own.name + local.name;
        routes.push({
            methods, uri: joinUri(own.prefix, local.prefix, uri[1]), name: name && !name.endsWith('.') ? name : undefined,
            middleware, ...target, location,
        });
    }
    return routes;
}

export function actionKey(controller: string, method: string): string {
    return `${controller}@${method}`.toLowerCase();
}

/** Добавляет к роутам artisan файл и строку из прочитанных файлов. */
export function attachLocations(routes: LaravelRoute[], scanned: LaravelRoute[]): LaravelRoute[] {
    const shape = (uri: string) => uri.replace(/\{[^}]*\}/g, '{}');
    return routes.map(route => {
        if (route.location) return route;
        let best: LaravelRoute | undefined;
        let bestScore = 0;
        for (const item of scanned) {
            const sameAction = route.controller && item.controller && route.method && item.method
                ? actionKey(route.controller, route.method) === actionKey(item.controller, item.method) : false;
            const sameUri = shape(route.uri) === shape(item.uri);
            // Замыкания сравниваем только по URI, контроллеры — только по действию.
            if (route.controller ? !sameAction : item.controller || !(sameUri || shape(route.uri).endsWith(shape(item.uri)) && item.uri !== '/')) continue;
            const verbs = item.methods.includes('ANY') || item.methods.some(verb => route.methods.includes(verb));
            if (!route.controller && !verbs) continue;
            const score = 1 + (sameUri ? 8 : shape(route.uri).endsWith(shape(item.uri)) ? 4 : 0)
                + (route.name && item.name && route.name.endsWith(item.name) ? 2 : 0) + (verbs ? 1 : 0);
            if (score > bestScore) {
                best = item;
                bestScore = score;
            }
        }
        return best ? { ...route, location: best.location } : route;
    });
}

export interface ControllerMethod { controller: string; method: string; line: number }

/** Классы (для __invoke) и методы файла с номерами строк. */
export function controllerMethods(source: string): ControllerMethod[] {
    const code = maskAnonymousClasses(maskAttributes(maskPhp(source)));
    const { namespace } = phpNames(code);
    const found: ControllerMethod[] = [];
    const classes = [...code.matchAll(CLASS_DECLARATION)].filter(match => match[1].toLowerCase() === 'class');
    for (const match of code.matchAll(/^([ \t\w]*)\bfunction\s+&?\s*(\w+)\s*\(/gm)) {
        const name = classes.filter(item => item.index < match.index).pop()?.[2];
        if (name && !/\b(?:private|protected|static)\b/.test(match[1])) {
            const controller = (namespace ? namespace + '\\' : '') + name;
            const offset = match.index + match[0].search(/\S/);
            found.push({ controller, method: match[2], line: code.slice(0, offset).split('\n').length - 1 });
        }
    }
    return found;
}

/** Разбивает команду из настроек на аргументы, чтобы не запускать её через оболочку. */
export function splitCommand(command: string): string[] {
    return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(match => match[1] ?? match[2] ?? match[3]);
}

export function routeTitle(route: LaravelRoute): string {
    return `${route.methods.join('|')} ${route.uri}${route.name ? ' · ' + route.name : ''}`;
}
