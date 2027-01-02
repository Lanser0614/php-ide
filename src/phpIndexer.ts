import {
    CLASS_DECLARATION, ENUM_CASE, maskAnonymousClasses, maskAttributes, maskPhp, memberDeclarations, phpNames,
} from './phpText';

export type ClassKind = 'class' | 'interface' | 'trait' | 'enum';

export interface MethodSymbol {
    name: string;
    signature?: string;
    summary?: string;
    returns?: string;
    static: boolean;
    visibility: string;
}

export interface PropertySymbol {
    name: string;
    static: boolean;
    visibility: string;
}

export interface ClassSymbol {
    kind: ClassKind;
    name: string;
    fqcn: string;
    namespace: string;
    extends?: string;
    parentFqcn?: string;
    methods: MethodSymbol[];
    properties: PropertySymbol[];
    constants: string[];
}

export interface FunctionSymbol {
    name: string;
    fqcn: string;
    namespace: string;
}

export interface FileIndex {
    namespace: string;
    classes: ClassSymbol[];
    functions: FunctionSymbol[];
}

const IDENT = '[A-Za-z_\\x80-\\xff][A-Za-z0-9_\\x80-\\xff]*';

export function findMatchingBrace(text: string, openIndex: number): number {
    let depth = 0;
    let quote: string | null = null;
    for (let i = openIndex; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === quote) {
                quote = null;
            }
            continue;
        }
        if (ch === '\'' || ch === '"') {
            quote = ch;
            continue;
        }
        if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

/**
 * Простейший (regex-ный) индексатор PHP-файла: классы/интерфейсы/трейты/enum,
 * их методы, свойства, константы и функции верхнего уровня.
 * Не заменяет полноценный парсер (phpactor/php-parser), используется только
 * как встроенный fallback для autocomplete, когда PHP LSP не установлен.
 */
export function indexPhpFile(content: string): FileIndex {
    const source = content;
    if (content.includes('<?')) content = maskPhp(content);
    content = maskAnonymousClasses(maskAttributes(content));
    const names = phpNames(content);
    const namespace = names.namespace;

    const classes: ClassSymbol[] = [];
    const classRanges: Array<{ start: number; end: number }> = [];

    const extendsRegex = /\s+extends\s+([\\\w\x80-\xff]+)/iy;
    for (const match of content.matchAll(CLASS_DECLARATION)) {
        const kind = match[1].toLowerCase() as ClassKind;
        const name = match[2];
        extendsRegex.lastIndex = match.index + match[0].length;
        const extendsName = extendsRegex.exec(content)?.[1];
        const openBrace = content.indexOf('{', match.index + match[0].length);
        if (openBrace === -1) {
            continue;
        }
        const closeBrace = findMatchingBrace(content, openBrace);
        const bodyEnd = closeBrace === -1 ? content.length : closeBrace;
        const body = content.slice(openBrace + 1, bodyEnd);
        classRanges.push({ start: match.index, end: bodyEnd });

        const methods: MethodSymbol[] = [];
        const methodRegex = new RegExp(`function\\s+&?\\s*(${IDENT})\\s*\\(`, 'g');
        let methodMatch: RegExpExecArray | null;
        while ((methodMatch = methodRegex.exec(body)) !== null) {
            const lineStart = body.lastIndexOf('\n', methodMatch.index) + 1;
            const prefix = body.slice(Math.max(lineStart, body.lastIndexOf('}', methodMatch.index) + 1), methodMatch.index);
            const start = openBrace + 1 + methodMatch.index;
            const declaration = source.slice(start, start + 1000).match(/^function\s+&?\s*([^{;]+)/);
            const signature = declaration?.[1].trim().replace(/\s+/g, ' ');
            const doc = source.slice(Math.max(0, start - 1800), start)
                .match(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/[\s\w]*$/)?.[1];
            const summary = doc?.replace(/^[\s*]+/, '').split(/\r?\n/)[0].trim();
            const visibilityMatch = prefix.match(/\b(public|protected|private)\b/);
            methods.push({
                name: methodMatch[1],
                signature,
                summary: summary?.startsWith('@') ? undefined : summary,
                returns: doc?.match(/@return\s+(\S+)/)?.[1],
                static: /\bstatic\b/.test(prefix),
                visibility: visibilityMatch ? visibilityMatch[1] : 'public',
            });
        }

        const members = memberDeclarations(body, closeBrace !== -1);
        const properties = members.properties.map(({ name, modifiers }): PropertySymbol => ({
            name,
            static: /\bstatic\b/.test(modifiers),
            visibility: modifiers.match(/\b(public|protected|private|var)\b(?!\()/)?.[1] ?? 'public',
        }));
        const cases = kind === 'enum' ? [...body.matchAll(ENUM_CASE)].map(item => item[1]) : [];
        const constants = [...cases, ...members.constants];

        classes.push({
            kind,
            name,
            fqcn: namespace ? `${namespace}\\${name}` : name,
            namespace,
            extends: extendsName,
            parentFqcn: extendsName && names.resolve(extendsName),
            methods,
            properties,
            constants,
        });
    }

    const functions: FunctionSymbol[] = [];
    const functionRegex = new RegExp(`^\\s*function\\s+&?\\s*(${IDENT})\\s*\\(`, 'gm');
    let functionMatch: RegExpExecArray | null;
    while ((functionMatch = functionRegex.exec(content)) !== null) {
        const position = functionMatch.index;
        if (classRanges.some((range) => position >= range.start && position <= range.end)) {
            continue;
        }
        const name = functionMatch[1];
        functions.push({
            name,
            namespace,
            fqcn: namespace ? `${namespace}\\${name}` : name,
        });
    }

    return { namespace, classes, functions };
}
