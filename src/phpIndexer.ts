import { maskPhp, phpNames } from './phpText';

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
    const names = phpNames(content);
    const namespace = names.namespace;

    const classes: ClassSymbol[] = [];
    const classRanges: Array<{ start: number; end: number }> = [];

    const classRegex = new RegExp(
        `\\b(?:(?:final|abstract|readonly)\\s+)*(class|interface|trait|enum)\\s+(${IDENT})(?:\\s+extends\\s+([\\\\A-Za-z0-9_\\x80-\\xff]+))?`,
        'gm',
    );
    let match: RegExpExecArray | null;
    while ((match = classRegex.exec(content)) !== null) {
        const kind = match[1] as ClassKind;
        const name = match[2];
        const extendsName = match[3];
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

        const properties: PropertySymbol[] = [];
        const propRegex = new RegExp(
            `^\\s*((?:(?:public|protected|private|readonly|static|var)\\s+)+)(?:[?\\\\A-Za-z0-9_|\\[\\]\\x80-\\xff]+\\s+)?\\$(${IDENT})`,
            'gm',
        );
        let propMatch: RegExpExecArray | null;
        while ((propMatch = propRegex.exec(body)) !== null) {
            const modifiers = propMatch[1];
            const visibilityMatch = modifiers.match(/\b(public|protected|private|var)\b/);
            properties.push({
                name: propMatch[2],
                static: /\bstatic\b/.test(modifiers),
                visibility: visibilityMatch ? visibilityMatch[1] : 'public',
            });
        }

        const constants: string[] = [];
        const constRegex = new RegExp(
            `^\\s*(?:(?:public|protected|private|final)\\s+)*const\\s+(${IDENT})`,
            'gm',
        );
        let constMatch: RegExpExecArray | null;
        while ((constMatch = constRegex.exec(body)) !== null) {
            constants.push(constMatch[1]);
        }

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
