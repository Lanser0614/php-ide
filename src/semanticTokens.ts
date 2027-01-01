export const SEMANTIC_TOKEN_TYPES = [
    'namespace',
    'class',
    'interface',
    'enum',
    'type',
    'function',
    'method',
    'property',
    'variable',
    'parameter',
    'constant',
] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];

export interface SemanticToken {
    line: number;
    start: number;
    length: number;
    type: SemanticTokenType;
}

interface RawToken {
    start: number;
    length: number;
    type: SemanticTokenType;
}

const NON_TYPE_WORDS = new Set([
    'int', 'integer', 'string', 'bool', 'boolean', 'float', 'double', 'array', 'object',
    'mixed', 'callable', 'iterable', 'void', 'null', 'false', 'true', 'self', 'static',
    'parent', 'resource', 'never', 'return', 'echo', 'print', 'yield', 'throw', 'new',
    'clone', 'include', 'include_once', 'require', 'require_once', 'public', 'protected',
    'private', 'readonly', 'var', 'const', 'function', 'fn', 'class', 'interface', 'trait',
    'enum', 'extends', 'implements', 'instanceof', 'use', 'namespace', 'as', 'global',
    'abstract', 'final', 'insteadof', 'match', 'switch', 'case', 'default', 'if', 'else',
    'elseif', 'for', 'foreach', 'while', 'do', 'try', 'catch', 'finally', 'break',
    'continue', 'goto', 'declare', 'endif', 'endforeach', 'endwhile', 'endfor', 'endswitch',
    'and', 'or', 'xor', 'not', 'empty', 'isset', 'unset', 'list', 'eval', 'exit', 'die', 'php',
]);

function findPhpRegions(content: string): Array<[number, number]> {
    const regions: Array<[number, number]> = [];
    const open = /<\?(?:php\b|=)/gi;
    let match: RegExpExecArray | null;
    while ((match = open.exec(content)) !== null) {
        const start = match.index;
        let end = content.indexOf('?>', start + match[0].length);
        if (end === -1) {
            end = content.length;
        } else {
            end += 2;
        }
        regions.push([start, end]);
        open.lastIndex = end;
    }
    return regions;
}

/** Заменяет содержимое строк и комментариев пробелами, сохраняя длины и переводы строк. */
function maskContent(content: string, regions: Array<[number, number]>): string {
    const out = content.split('');
    const blank = (from: number, to: number): void => {
        for (let k = from; k < to; k++) {
            if (out[k] !== '\n') {
                out[k] = ' ';
            }
        }
    };

    for (const [start, end] of regions) {
        let i = start;
        while (i < end) {
            const ch = content[i];
            const next = content[i + 1];

            if (ch === '/' && next === '/') {
                const lineEnd = content.indexOf('\n', i);
                const stop = lineEnd === -1 || lineEnd > end ? end : lineEnd;
                blank(i, stop);
                i = stop;
                continue;
            }
            if (ch === '#' && next !== '[') {
                const lineEnd = content.indexOf('\n', i);
                const stop = lineEnd === -1 || lineEnd > end ? end : lineEnd;
                blank(i, stop);
                i = stop;
                continue;
            }
            if (ch === '/' && next === '*') {
                let close = content.indexOf('*/', i + 2);
                if (close === -1 || close + 2 > end) {
                    close = end;
                } else {
                    close += 2;
                }
                blank(i, Math.min(close, end));
                i = Math.min(close, end);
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
                        const closeLineEnd = content.indexOf('\n', closeLineStart);
                        const stop = closeLineEnd === -1 || closeLineEnd > end ? end : closeLineEnd;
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
    }
    return out.join('');
}

function findMatching(text: string, open: number, openCh: string, closeCh: string): number {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (ch === openCh) {
            depth++;
        } else if (ch === closeCh) {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

/**
 * Эвристическая семантическая разметка PHP-файла: классы/интерфейсы/трейты/enum,
 * namespace/use, функции/методы, свойства, переменные, параметры, константы.
 * Используется для подсветки в стиле PhpStorm, дополняя TextMate-грамматику.
 */
export function computeSemanticTokens(content: string): SemanticToken[] {
    const regions = findPhpRegions(content);
    if (regions.length === 0) {
        return [];
    }
    const masked = maskContent(content, regions);
    const claimed = new Uint8Array(content.length);
    const raw: RawToken[] = [];

    const inPhp = (offset: number): boolean =>
        regions.some(([start, end]) => offset >= start && offset < end);

    const add = (start: number, length: number, type: SemanticTokenType): boolean => {
        if (length <= 0 || start < 0 || start + length > content.length || !inPhp(start)) {
            return false;
        }
        for (let i = start; i < start + length; i++) {
            if (claimed[i]) {
                return false;
            }
        }
        for (let i = start; i < start + length; i++) {
            claimed[i] = 1;
        }
        raw.push({ start, length, type });
        return true;
    };

    const addQualified = (text: string, absStart: number, lastType: SemanticTokenType): void => {
        let offset = absStart;
        let value = text;
        if (value.startsWith('\\')) {
            offset++;
            value = value.slice(1);
        }
        const parts = value.split('\\');
        for (let i = 0; i < parts.length; i++) {
            const type: SemanticTokenType = i === parts.length - 1 ? lastType : 'namespace';
            add(offset, parts[i].length, type);
            offset += parts[i].length + 1;
        }
    };

    let match: RegExpExecArray | null;

    // 1. Объявления классов/интерфейсов/трейтов/enum + диапазоны тел классов.
    const localKinds = new Map<string, SemanticTokenType>();
    const classRanges: Array<[number, number]> = [];
    const classDeclRegex = /\b(class|interface|trait|enum)\s+([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = classDeclRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const keyword = match[1];
        const type: SemanticTokenType =
            keyword === 'interface' ? 'interface' :
            keyword === 'trait' ? 'type' :
            keyword === 'enum' ? 'enum' : 'class';
        const name = match[2];
        const nameStart = match.index + match[0].lastIndexOf(name);
        add(nameStart, name.length, type);
        localKinds.set(name.toLowerCase(), type);

        const open = masked.indexOf('{', match.index + match[0].length);
        if (open !== -1) {
            const close = findMatching(masked, open, '{', '}');
            if (close !== -1) {
                classRanges.push([match.index, close]);
            }
        }
    }

    // 2. Диапазоны списков параметров функций/методов/замыканий/стрелочных функций.
    const paramRanges: Array<[number, number]> = [];
    const funcSigRegex = /\b(?:function|fn)\b[^\n(]*\(/g;
    while ((match = funcSigRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const open = match.index + match[0].length - 1;
        const close = findMatching(masked, open, '(', ')');
        if (close !== -1) {
            paramRanges.push([open, close]);
        }
    }

    // 3. Объявления функций и методов.
    const funcDeclRegex = /\bfunction\s+&?\s*([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)\s*\(/g;
    while ((match = funcDeclRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const name = match[1];
        const nameStart = match.index + match[0].lastIndexOf(name);
        const inClass = classRanges.some(([start, end]) => match!.index > start && match!.index < end);
        add(nameStart, name.length, inClass ? 'method' : 'function');
    }

    // 4. Объявления namespace.
    const nsRegex = /\bnamespace\s+(\\?[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*(?:\\[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)*)/g;
    while ((match = nsRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const fq = match[1];
        addQualified(fq, match.index + match[0].lastIndexOf(fq), 'namespace');
    }

    // 5. Импорты use (последний сегмент — класс, остальные — namespace).
    const useRegex = /\buse\s+(?!function\b|const\b)([^;]+);/g;
    while ((match = useRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const statement = match[1];
        if (statement.trimStart().startsWith('(') || statement.includes('$')) {
            continue;
        }
        const statementBase = match.index + match[0].indexOf(statement);
        let cursor = 0;
        for (const rawPart of statement.split(',')) {
            const partIndex = statement.indexOf(rawPart, cursor);
            cursor = partIndex + rawPart.length;
            const trimmed = rawPart.trim();
            if (!trimmed || trimmed.includes('{')) {
                continue;
            }
            const absStart = statementBase + partIndex + rawPart.indexOf(trimmed);
            const asMatch = trimmed.match(
                /^(\\?[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*(?:\\[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)*)\s+as\s+([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)$/i,
            );
            const namePart = asMatch ? asMatch[1] : trimmed;
            if (!/^\\?[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff\\]*$/.test(namePart)) {
                continue;
            }
            addQualified(namePart, absStart, 'class');
            if (asMatch) {
                const alias = asMatch[2];
                add(absStart + trimmed.lastIndexOf(alias), alias.length, 'class');
            }
        }
    }

    // 6. Полные имена с namespace (App\Models\User, \Foo\Bar).
    const qualifiedRegex =
        /(?<![A-Za-z0-9_\\\x80-\xff])\\?[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*(?:\\[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)+/g;
    while ((match = qualifiedRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        let j = match.index + match[0].length;
        while (j < masked.length && (masked[j] === ' ' || masked[j] === '\t')) {
            j++;
        }
        addQualified(match[0], match.index, masked[j] === '(' ? 'function' : 'class');
    }

    // 7. Ссылки на классы после new / extends / instanceof.
    const classRefRegex = /\b(new|extends|instanceof)\s+(\\?[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = classRefRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const name = match[2];
        const after = masked[match.index + match[0].length] ?? '';
        if (name === 'class' || after === '\\') {
            continue;
        }
        const nameStart = match.index + match[0].lastIndexOf(name);
        add(nameStart, name.length, localKinds.get(name.toLowerCase()) ?? 'class');
    }

    // 8. Интерфейсы после implements.
    const implementsRegex = /\bimplements\s+([^{]+)/g;
    while ((match = implementsRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const list = match[1];
        const listStart = match.index + match[0].indexOf(list);
        const idRegex = /[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*/g;
        let idMatch: RegExpExecArray | null;
        while ((idMatch = idRegex.exec(list)) !== null) {
            const idx = idMatch.index;
            if (list[idx - 1] === '\\' || list[idx + idMatch[0].length] === '\\') {
                continue;
            }
            add(listStart + idx, idMatch[0].length, localKinds.get(idMatch[0].toLowerCase()) ?? 'class');
        }
    }

    // 9. Статический доступ: Class::method() / Class::CONSTANT / self::...
    const staticRegex =
        /(\\?[A-Za-z_\x80-\xff][A-Za-z0-9_\\\x80-\xff]*)::\s*([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = staticRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const left = match[1];
        const right = match[2];
        const leftStart = match.index;
        const rightStart = match.index + match[0].lastIndexOf(right);
        const lowerLeft = left.toLowerCase();
        if (!left.includes('\\') && lowerLeft !== 'self' && lowerLeft !== 'static' && lowerLeft !== 'parent' && masked[leftStart - 1] !== '$') {
            add(leftStart, left.length, localKinds.get(lowerLeft) ?? 'class');
        }
        let j = rightStart + right.length;
        while (j < masked.length && (masked[j] === ' ' || masked[j] === '\t')) {
            j++;
        }
        add(rightStart, right.length, masked[j] === '(' ? 'method' : 'constant');
    }

    // 10. Доступ к членам: ->method() / ->property / ?->...
    const memberRegex = /(?:\?->|->)\s*([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = memberRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const name = match[1];
        const nameStart = match.index + match[0].lastIndexOf(name);
        let j = nameStart + name.length;
        while (j < masked.length && (masked[j] === ' ' || masked[j] === '\t')) {
            j++;
        }
        add(nameStart, name.length, masked[j] === '(' ? 'method' : 'property');
    }

    // 11. Тип перед переменной (параметры, свойства, promoted-свойства): Foo $bar, ?Foo $bar.
    const typeHintRegex =
        /(?<![A-Za-z0-9_\\\x80-\xff])(\??)([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)[ \t]+(?:&[ \t]*)?(\$[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = typeHintRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const typeName = match[2];
        if (NON_TYPE_WORDS.has(typeName.toLowerCase())) {
            continue;
        }
        const typeStart = match.index + match[0].indexOf(match[1] + typeName) + match[1].length;
        add(typeStart, typeName.length, localKinds.get(typeName.toLowerCase()) ?? 'class');
    }

    // 12. Простой тип возврата: ): Foo / ): ?Foo.
    const returnTypeRegex = /\)\s*:\s*\??([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = returnTypeRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const typeName = match[1];
        const after = masked[match.index + match[0].length] ?? '';
        if (after === '\\' || NON_TYPE_WORDS.has(typeName.toLowerCase())) {
            continue;
        }
        add(match.index + match[0].lastIndexOf(typeName), typeName.length, localKinds.get(typeName.toLowerCase()) ?? 'class');
    }

    // 13. Объявления свойств (включая promoted): public string $name.
    const propertyRegex =
        /\b(?:public|protected|private|var|readonly|static)\b(?:\s+(?:public|protected|private|var|readonly|static)\b)*\s+(?:[?\\A-Za-z0-9_|\x80-\xff]+\s+)?(\$[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = propertyRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const variable = match[1];
        const start = match.index + match[0].lastIndexOf(variable);
        add(start, variable.length, 'property');
    }

    // 14. Константы и case в enum.
    const constRegex = /\b(?:const|case)\s+([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    while ((match = constRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const name = match[1];
        add(match.index + match[0].lastIndexOf(name), name.length, 'constant');
    }

    // 15. Переменные: параметры / обычные переменные.
    const variableRegex = /\$[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*/g;
    while ((match = variableRegex.exec(masked)) !== null) {
        if (!inPhp(match.index)) {
            continue;
        }
        const start = match.index;
        const isParameter = paramRanges.some(([open, close]) => start > open && start < close);
        add(start, match[0].length, isParameter ? 'parameter' : 'variable');
    }

    // Преобразование абсолютных смещений в (line, start).
    const lineStarts = [0];
    for (let i = 0; i < content.length; i++) {
        if (content[i] === '\n') {
            lineStarts.push(i + 1);
        }
    }
    const toLineCol = (offset: number): { line: number; start: number } => {
        let low = 0;
        let high = lineStarts.length - 1;
        while (low < high) {
            const mid = (low + high + 1) >> 1;
            if (lineStarts[mid] <= offset) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return { line: low, start: offset - lineStarts[low] };
    };

    return raw
        .sort((a, b) => a.start - b.start)
        .map((token) => {
            const pos = toLineCol(token.start);
            return { line: pos.line, start: pos.start, length: token.length, type: token.type };
        });
}
