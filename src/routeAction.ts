export interface RouteAction {
    controller: string;
    method?: string;
    kind: 'method' | 'class';
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const IDENT = '[A-Za-z_\\x80-\\xff][A-Za-z0-9_\\x80-\\xff]*';
const QUALIFIED = '[\\\\A-Za-z_\\x80-\\xff][\\\\A-Za-z0-9_\\x80-\\xff]*';

/**
 * Находит действие роута в позиции курсора:
 *   [CatalogController::class, 'index']  и  'CatalogController@index'
 * Возвращает контроллер, метод и тип токена под курсором, либо null.
 */
export function routeActionAt(text: string, offset: number): RouteAction | null {
    const pair = new RegExp(`(${QUALIFIED})::class\\s*,\\s*['"](${IDENT})['"]`, 'g');
    let match: RegExpExecArray | null;
    while ((match = pair.exec(text)) !== null) {
        const classStart = match.index;
        const classEnd = classStart + match[1].length;
        const methodStart = match.index + match[0].lastIndexOf(match[2]);
        const methodEnd = methodStart + match[2].length;
        if (offset >= classStart && offset < classEnd) {
            return { controller: match[1], method: match[2], kind: 'class' };
        }
        if (offset >= methodStart && offset < methodEnd) {
            return { controller: match[1], method: match[2], kind: 'method' };
        }
    }

    const at = new RegExp(`['"](${QUALIFIED})@(${IDENT})['"]`, 'g');
    while ((match = at.exec(text)) !== null) {
        const classStart = match.index + match[0].indexOf(match[1]);
        const classEnd = classStart + match[1].length;
        const methodStart = match.index + match[0].indexOf('@') + 1;
        const methodEnd = methodStart + match[2].length;
        if (offset >= classStart && offset < classEnd) {
            return { controller: match[1], method: match[2], kind: 'class' };
        }
        if (offset >= methodStart && offset < methodEnd) {
            return { controller: match[1], method: match[2], kind: 'method' };
        }
    }

    return null;
}

/** Смещение имени метода `function <name>(` внутри содержимого файла, либо -1. */
export function findMethodOffset(content: string, method: string): number {
    const regex = new RegExp(`\\bfunction\\s+&?\\s*(${escapeRegExp(method)})\\s*\\(`, 'g');
    const match = regex.exec(content);
    if (!match) {
        return -1;
    }
    return match.index + match[0].lastIndexOf(method);
}

/** Смещение имени класса/интерфейса/трейта/enum, либо -1. */
export function findClassOffset(content: string, className: string): number {
    const regex = new RegExp(
        `\\b(?:final\\s+|abstract\\s+|readonly\\s+)?(class|interface|trait|enum)\\s+(${escapeRegExp(className)})\\b`,
        'g',
    );
    const match = regex.exec(content);
    if (!match) {
        return -1;
    }
    return match.index + match[0].lastIndexOf(className);
}

export function offsetToPosition(content: string, offset: number): { line: number; character: number } {
    const before = content.slice(0, offset);
    const lines = before.split('\n');
    return { line: lines.length - 1, character: lines[lines.length - 1].length };
}
