import { maskPhp } from './phpText';

export type PhpClassKind = 'class' | 'interface' | 'trait' | 'enum';

export interface PhpClassDecl {
    kind: PhpClassKind;
    name: string;
}

/**
 * Определяет, объявлен ли в PHP-файле класс/интерфейс/трейт/enum.
 * Строки, комментарии и HTML игнорируются. Возвращает первое объявление или null.
 */
export function detectPhpClass(content: string): PhpClassDecl | null {
    const regex = /\b(?:abstract\s+|final\s+|readonly\s+)?(class|interface|trait|enum)\s+([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)/g;
    const masked = maskPhp(content);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(masked)) !== null) {
        const keyword = match[1];
        const name = match[2];
        // `new class {` без имени и `Foo::class` (без идентификатора) не подходят.
        if (!name) {
            continue;
        }
        return { kind: keyword as PhpClassKind, name };
    }
    return null;
}
