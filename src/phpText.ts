/** Маскирует HTML, строки и комментарии, сохраняя смещения UTF-16 и переводы строк. */
export function maskPhp(content: string): string {
    const out = content.split('');
    const blank = (from: number, to: number): void => {
        for (let k = from; k < to; k++) {
            if (out[k] !== '\n') {
                out[k] = ' ';
            }
        }
    };

    const open = /<\?(?:php\b|=)/gi;
    const end = content.length;
    let previous = 0;
    while (open.exec(content) !== null) {
        blank(previous, open.lastIndex);
        let i = open.lastIndex;
        while (i < end) {
            const ch = content[i];
            const next = content[i + 1];

            if (ch === '?' && next === '>') {
                blank(i, i + 2);
                i += 2;
                break;
            }
            if ((ch === '/' && next === '/') || (ch === '#' && next !== '[')) {
                let stop = i;
                while (stop < end && content[stop] !== '\n' && content[stop] !== '\r' && !content.startsWith('?>', stop)) {
                    stop++;
                }
                blank(i, stop);
                i = stop;
                continue;
            }
            if (ch === '/' && next === '*') {
                const close = content.indexOf('*/', i + 2);
                const stop = close === -1 ? end : close + 2;
                blank(i, stop);
                i = stop;
                continue;
            }
            if (ch === '\'' || ch === '"' || ch === '`') {
                const quote = ch;
                let j = i + 1;
                while (j < end) {
                    const c = content[j];
                    if (c === '\\') {
                        j += 2;
                        continue;
                    }
                    if (c === quote) {
                        j++;
                        break;
                    }
                    j++;
                }
                const stop = Math.min(j, end);
                blank(i, stop);
                i = stop;
                continue;
            }
            if (ch === '<' && content.startsWith('<<<', i)) {
                const lineEnd = content.indexOf('\n', i);
                const headerEnd = lineEnd === -1 || lineEnd > end ? end : lineEnd;
                const header = content.slice(i, headerEnd);
                const hm = header.match(
                    /<<<[ \t]*(?:'([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)'|"([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)"|([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*))/,
                );
                if (hm && headerEnd < end) {
                    const label = hm[1] ?? hm[2] ?? hm[3];
                    const rest = content.slice(headerEnd + 1, end);
                    const closeMatch = new RegExp(`^[ \\t]*${label}\\b`, 'm').exec(rest);
                    if (closeMatch) {
                        const closeLineStart = headerEnd + 1 + closeMatch.index;
                        const stop = closeLineStart + closeMatch[0].length;
                        blank(i, stop);
                        i = stop;
                        continue;
                    }
                    blank(i, end);
                    i = end;
                    continue;
                }
            }
            i++;
        }
        previous = i;
        open.lastIndex = i;
    }
    blank(previous, end);
    return out.join('');
}

const IDENT = '[A-Za-z_\\x80-\\xff][\\w\\x80-\\xff]*';
/** Тип целиком: ?Foo, A|B, A&B, (A&B)|null. */
const TYPE = (atom => `\\??${atom}(?:\\s*[|&]\\s*${atom})*`)('(?:\\([^()$]*\\)|[\\\\\\w\\x80-\\xff]+)');

/** Модификаторы свойства, включая private(set) из PHP 8.4. */
const PROPERTY_MODIFIERS = '(?:(?:(?:public|protected|private)(?:\\(set\\))?|var|readonly|static|final|abstract)\\s+)+';
/** Переменная с необязательным типом перед ней. Имя — в первой группе. */
const TYPED_VARIABLE = `(?:${TYPE}\\s+)?(\\$${IDENT})`;
/** Обычные свойства и параметры конструктора с модификатором видимости. */
export const PROPERTY_DECLARATION = new RegExp(`\\b${PROPERTY_MODIFIERS}${TYPED_VARIABLE}`, 'g');
/** Константа, в том числе с типом: const string A = 'a'. */
export const CONST_DECLARATION = new RegExp(`\\bconst\\s+(?:${TYPE}\\s+)?(${IDENT})\\s*=`, 'gi');
const MODIFIERS_PREFIX = new RegExp('^' + PROPERTY_MODIFIERS);
const PROPERTY_ITEM = new RegExp(`\\s*(\\$${IDENT})`, 'y');
const CONST_ITEM = new RegExp(`\\s*(${IDENT})(?=\\s*=)`, 'y');
/** case в enum. Ветки switch заканчиваются двоеточием и не подходят. */
export const ENUM_CASE = new RegExp(`\\bcase\\s+(${IDENT})\\s*(?=[=;])`, 'gi');
/**
 * Вид и имя. Не подходят Foo::class, $class, $a->class и последняя часть Lib\Enum,
 * а также ключевые слова вместо имени: new class extends Foo, use Enum as Base.
 */
export const CLASS_DECLARATION =
    new RegExp(`(?<!::\\s*|->\\s*|[$\\\\])\\b(class|interface|trait|enum)\\s+(?!(?:extends|implements|instanceof|as)\\b)(${IDENT})`, 'gi');

/** Позиция скобки, парной к открывающей, или -1. На вход нужен результат maskPhp. */
function closingBracket(code: string, open: number): number {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
        if ('([{'.includes(code[i])) depth++;
        else if (')]}'.includes(code[i]) && --depth === 0) return i;
    }
    return -1;
}

/** Убирает атрибуты #[...]: они могут стоять на одной строке с объявлением. Смещения сохраняются. */
export function maskAttributes(code: string): string {
    let result = '';
    let from = 0;
    for (let start; (start = code.indexOf('#[', from)) >= 0;) {
        const end = closingBracket(code, start + 1);
        // Атрибут ещё не дописан: остальной код не трогаем.
        if (end < 0) break;
        result += code.slice(from, start) + code.slice(start, end + 1).replace(/[^\n]/g, ' ');
        from = end + 1;
    }
    return result + code.slice(from);
}

/** Тело класса без содержимого вложенных { }: остаются только его собственные объявления. */
function classLevel(body: string): string {
    let result = '';
    let from = 0;
    let depth = 0;
    for (const { 0: brace, index } of body.matchAll(/[{}]/g)) {
        if (brace === '{' && depth++ === 0) {
            result += body.slice(from, index + 1);
            from = index + 1;
        } else if (brace === '}' && --depth === 0) {
            result += body.slice(from, index).replace(/[^\n]/g, ' ');
            from = index;
        }
    }
    return result + body.slice(from);
}

/** Имена из списка через запятую: $x = [1, 2], $y; или X = 1, Y = 2; */
function declaredNames(code: string, from: number, item: RegExp): string[] {
    const names: string[] = [];
    let depth = 0;
    let next = true;
    for (let i = from; i < code.length; i++) {
        if (next) {
            item.lastIndex = i;
            const match = item.exec(code);
            if (!match) break;
            names.push(match[1]);
            i = item.lastIndex;
            next = false;
        }
        const ch = code[i];
        if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth--;
        else if (ch === ';' || ch === '{' || ch === '}') break;
        else if (ch === ',' && depth === 0) next = true;
    }
    return names;
}

export interface MemberDeclarations {
    properties: { name: string; modifiers: string }[];
    constants: string[];
}

/**
 * Свойства (вместе с promoted) и константы из тела класса. Строки и атрибуты должны быть замаскированы.
 * closed = false для недописанного класса: скобки в нём не сходятся, поэтому вложенный код не отбрасываем.
 */
export function memberDeclarations(body: string, closed: boolean): MemberDeclarations {
    const code = closed ? classLevel(body) : body;
    const constructor = /\bfunction\s+&?\s*__construct\s*\(/i.exec(code);
    const open = constructor ? constructor.index + constructor[0].length - 1 : -1;
    const close = constructor ? closingBracket(code, open) : -1;
    const properties: MemberDeclarations['properties'] = [];
    for (const match of code.matchAll(PROPERTY_DECLARATION)) {
        const start = match.index + match[0].lastIndexOf(match[1]);
        const modifiers = MODIFIERS_PREFIX.exec(match[0])![0];
        // В конструкторе после запятой идёт следующий параметр, а не ещё одно свойство.
        const promoted = open >= 0 && start > open && (close < 0 || start < close);
        const names = promoted ? [match[1]] : declaredNames(code, start, PROPERTY_ITEM);
        properties.push(...names.map(name => ({ name: name.slice(1), modifiers })));
    }
    const constants = [...code.matchAll(CONST_DECLARATION)].flatMap(match =>
        declaredNames(code, match.index + match[0].lastIndexOf(match[1]), CONST_ITEM));
    return { properties, constants };
}

export const ANONYMOUS_CLASS = /\bnew\s+(?:#\[[^\]]*\]\s*)*(?:readonly\s+)?class\b/gi;

/** Тела анонимных классов от { до }. У недописанного end = -1. */
function anonymousClasses(code: string): { start: number; end: number }[] {
    const bodies: { start: number; end: number }[] = [];
    for (const match of code.matchAll(ANONYMOUS_CLASS)) {
        // В аргументах конструктора могут быть замыкания, их фигурные скобки пропускаем.
        let depth = 0;
        let start = -1;
        let end = -1;
        for (let i = match.index + match[0].length; i < code.length; i++) {
            const ch = code[i];
            if (start < 0 && ch === '(') depth++;
            else if (start < 0 && ch === ')') depth--;
            else if (start < 0 && ch === '{' && depth === 0) {
                start = i;
                depth = 1;
            } else if (start >= 0 && ch === '{') depth++;
            else if (start >= 0 && ch === '}' && --depth === 0) {
                end = i;
                break;
            }
        }
        if (start >= 0) bodies.push({ start, end });
    }
    return bodies;
}

/** Дописанные тела анонимных классов. На вход нужен результат maskPhp. */
export function anonymousClassBodies(code: string): { start: number; end: number }[] {
    return anonymousClasses(code).filter(({ end }) => end >= 0);
}

/** Имя класса, внутри которого заканчивается код. У анонимного класса имени нет. */
export function enclosingClassName(before: string): string | undefined {
    const code = maskPhp(before);
    if (anonymousClasses(code).some(({ end }) => end < 0)) return undefined;
    return [...code.matchAll(CLASS_DECLARATION)].pop()?.[2];
}

/** Убирает тела анонимных классов: их методы не принадлежат внешнему классу. Смещения сохраняются. */
export function maskAnonymousClasses(code: string): string {
    for (const { start, end } of anonymousClassBodies(code)) {
        code = code.slice(0, start + 1) + code.slice(start + 1, end).replace(/[^\n]/g, ' ') + code.slice(end);
    }
    return code;
}

/** Только имена объявлений. Вызовы, импорты и обращения к свойствам остаются у Go to Definition. */
export function phpDeclarationNames(content: string): { start: number; name: string }[] {
    const code = maskPhp(content);
    const names: { start: number; name: string }[] = [];
    const patterns = [CLASS_DECLARATION, new RegExp(`\\bfunction\\b\\s*&?\\s*(${IDENT})\\s*\\(`, 'gi'), CONST_DECLARATION, ENUM_CASE, PROPERTY_DECLARATION];
    for (const pattern of patterns) {
        for (const match of code.matchAll(pattern)) {
            const name = match[match.length - 1];
            names.push({ start: match.index + match[0].lastIndexOf(name), name });
        }
    }
    return names.sort((a, b) => a.start - b.start);
}

/** Разрешение имён для кода с одним namespace на файл. */
export function phpNames(code: string) {
    const namespace = code.match(/\bnamespace\s+([\w\\\x80-\xff]+)\s*[;{]/i)?.[1] ?? '';
    const imports = new Map<string, string>();
    for (const match of code.matchAll(/\buse\s+(?!function\b|const\b)([^;()]+);/gi)) {
        const group = match[1].match(/^([\w\\]+)\\\{(.+)\}$/s);
        for (const item of (group?.[2] ?? match[1]).split(',')) {
            const parts = item.trim().match(/^\\?([\w\\\x80-\xff]+)(?:\s+as\s+(\w+))?$/i);
            if (!parts) continue;
            const alias = parts[2] ?? parts[1].split('\\').pop()!;
            imports.set(alias.toLowerCase(), (group ? group[1] + '\\' : '') + parts[1]);
        }
    }
    function resolve(name: string): string {
        if (name.startsWith('\\')) return name.slice(1);
        const [head, ...rest] = name.split('\\');
        const target = imports.get(head.toLowerCase());
        if (target) return [target, ...rest].join('\\');
        return namespace ? namespace + '\\' + name : name;
    }
    return { namespace, imports, resolve };
}
