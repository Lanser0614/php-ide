import { CLASS_DECLARATION, maskPhp } from './phpText';

export type PhpClassKind = 'class' | 'interface' | 'trait' | 'enum';

export interface PhpClassDecl {
    kind: PhpClassKind;
    name: string;
}

/**
 * Определяет, объявлен ли в PHP-файле класс/интерфейс/трейт/enum.
 * Строки, комментарии и HTML игнорируются. Возвращает первое объявление или null.
 * У анонимного класса имени нет, он не подходит.
 */
export function detectPhpClass(content: string): PhpClassDecl | null {
    for (const [, kind, name] of maskPhp(content).matchAll(CLASS_DECLARATION)) {
        return { kind: kind.toLowerCase() as PhpClassKind, name };
    }
    return null;
}
