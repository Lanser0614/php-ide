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

/** Обычные свойства и параметры конструктора с модификатором видимости. */
export const PROPERTY_DECLARATION =
    /\b(?:public|protected|private|var|readonly|static)\b(?:\s+(?:public|protected|private|var|readonly|static)\b)*\s+(?:[?\\A-Za-z0-9_|\x80-\xff]+\s+)?(\$[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;

/** Только имена объявлений. Вызовы, импорты и обращения к свойствам остаются у Go to Definition. */
export function phpDeclarationNames(content: string): { start: number; name: string }[] {
    const code = maskPhp(content);
    const names: { start: number; name: string }[] = [];
    const patterns = [
        /(?<!::\s*)\b(?:class|interface|trait|enum)\s+(?!extends\b|implements\b)([A-Za-z_\x80-\xff][\w\x80-\xff]*)/gi,
        /\bfunction\b\s*&?\s*([A-Za-z_\x80-\xff][\w\x80-\xff]*)\s*\(/gi,
        /\bconst\s+(?:[?\\\w|]+\s+)?([A-Za-z_\x80-\xff][\w\x80-\xff]*)\s*=/gi,
        /\bcase\s+([A-Za-z_\x80-\xff][\w\x80-\xff]*)\s*(?=[=;])/gi,
        PROPERTY_DECLARATION,
    ];
    for (const pattern of patterns) {
        for (const match of code.matchAll(pattern)) {
            const name = match[1];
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
