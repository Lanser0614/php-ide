import { ANONYMOUS_CLASS, CLASS_DECLARATION, maskPhp, phpNames } from './phpText';

export interface ClassNamePosition {
    prefix: string;
    /** declaration — имя нового класса после `class`, import — строка `use` вне класса. */
    kind: 'reference' | 'declaration' | 'import';
}

/** Определяет, что перед курсором пишут имя класса, а не переменную, метод, строку или комментарий. */
export function classNamePosition(before: string): ClassNamePosition | undefined {
    const prefix = before.match(/(?:^|[^\w$\\\x80-\xff])([A-Za-z_]\w*)$/)?.[1];
    if (!prefix) return undefined;
    // В строках и комментариях маска стирает и само слово.
    const code = maskPhp(before);
    if (!code.endsWith(prefix)) return undefined;
    const head = code.slice(0, -prefix.length);
    if (/(?:->|::)\s*$/.test(head)) return undefined;
    // После new class имени нет, там пишут extends или implements.
    if (/\bnew\s+(?:readonly\s+)?class\s+$/i.test(head)) return undefined;
    if (/(?<![$\\])\b(?:class|interface|trait|enum)\s+$/.test(head) && !/(?:->|::)\s*\w+\s+$/.test(head)) return { prefix, kind: 'declaration' };
    if (/\b(?:function|const|namespace|as|goto)\s+&?\s*$/.test(head)) return undefined;
    if (/(?:^|[;}\s])use\s+$/.test(head)) {
        const depth = [...head].reduce((sum, ch) => sum + (ch === '{' ? 1 : ch === '}' ? -1 : 0), 0);
        if (depth === 0) return { prefix, kind: 'import' };
    }
    return { prefix, kind: 'reference' };
}

export interface ClassInsertion {
    text: string;
    /** Строка `use`, которую нужно добавить: номер строки и текст с переводами строк. */
    use?: { line: number; text: string };
}

/** Как вставить класс в файл: коротким именем, с новым `use` или полным именем при конфликте. */
export function insertClass(content: string, fqcn: string, kind: ClassNamePosition['kind'], taken: (fqcn: string) => boolean): ClassInsertion {
    if (kind === 'import') return { text: fqcn };
    const short = fqcn.split('\\').pop()!;
    const code = maskPhp(content);
    // Дальше начала класса use подключает трейты, а не импортирует имена.
    const starts = [CLASS_DECLARATION, ANONYMOUS_CLASS].map(pattern => code.search(pattern)).filter(offset => offset >= 0);
    const top = code.slice(0, Math.min(code.length, ...starts));
    const { namespace, imports } = phpNames(top);
    const imported = imports.get(short.toLowerCase());
    if (imported) return { text: imported.toLowerCase() === fqcn.toLowerCase() ? short : '\\' + fqcn };
    const local = namespace ? namespace + '\\' + short : short;
    if (local.toLowerCase() === fqcn.toLowerCase()) return { text: short };
    if (taken(local)) return { text: '\\' + fqcn };

    const lineOf = (offset: number) => content.slice(0, offset).split('\n').length - 1;
    const uses = [...top.matchAll(/^[ \t]*use\s+[^;()]+;/gm)];
    const last = uses[uses.length - 1];
    if (last) return { text: short, use: { line: lineOf(last.index + last[0].length) + 1, text: `use ${fqcn};\n` } };
    const header = top.match(/\bnamespace\s+[\w\\]+\s*;/) ?? top.match(/\bdeclare\s*\([^)]*\)\s*;/);
    const line = header ? lineOf(header.index! + header[0].length) + 1 : lineOf(content.search(/<\?php/i)) + 1;
    return { text: short, use: { line, text: `\nuse ${fqcn};\n` } };
}
