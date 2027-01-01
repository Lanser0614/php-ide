import * as path from 'node:path';

export interface Psr4Entry {
    /** Нормализованный префикс неймспейса: всегда заканчивается на `\`, либо пустая строка. */
    prefix: string;
    /** Каталоги относительно корня composer.json (с прямыми слэшами). */
    dirs: string[];
    /** true, если запись пришла из autoload-dev. */
    dev: boolean;
}

export type ClassModifier = 'class' | 'final class' | 'abstract class' | 'readonly class';

export interface ClassInfo {
    namespace: string;
    shortName: string;
    fqcn: string;
}

export interface GenerateClassOptions {
    namespace?: string;
    shortName: string;
    modifier?: ClassModifier;
    extends?: string;
    implements?: string[];
    strictTypes?: boolean;
}

const IDENTIFIER = /^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*$/;
// PHP допускает ключевые слова в сегментах namespace, но не в имени класса.
const RESERVED = new Set((
    'abstract and array as break callable case catch class clone const continue declare default die do ' +
    'echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final ' +
    'finally fn for foreach function global goto if implements include include_once instanceof insteadof ' +
    'interface isset list match namespace new or print private protected public readonly require require_once ' +
    'return static switch throw trait try unset use var while xor yield __halt_compiler ' +
    'self parent int float bool string true false null void iterable object mixed never ' +
    '__class__ __dir__ __file__ __function__ __line__ __method__ __namespace__ __trait__ __property__'
).split(' '));

export function normalizePrefix(prefix: string): string {
    let normalized = prefix.trim().replace(/^\\+/, '');
    if (normalized.length > 0 && !normalized.endsWith('\\')) {
        normalized += '\\';
    }
    return normalized;
}

function toDirs(value: unknown): string[] {
    if (typeof value === 'string') {
        return [value];
    }
    if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === 'string');
    }
    return [];
}

function normalizeDir(dir: string): string {
    const normalized = dir.replace(/\\/g, '/').replace(/\/+$/, '');
    return normalized.length === 0 ? '.' : normalized;
}

/**
 * Разбирает секции autoload.psr-4 и autoload-dev.psr-4 из содержимого composer.json.
 * Результат отсортирован по длине префикса (более длинные — первыми).
 */
export function parsePsr4(composerJson: string): Psr4Entry[] {
    let data: unknown;
    try {
        data = JSON.parse(composerJson);
    } catch (error) {
        throw new Error(`composer.json содержит некорректный JSON: ${(error as Error).message}`);
    }
    if (!data || typeof data !== 'object') {
        return [];
    }

    const map = new Map<string, Psr4Entry>();

    const add = (section: unknown, dev: boolean): void => {
        if (!section || typeof section !== 'object') {
            return;
        }
        const psr4 = (section as Record<string, unknown>)['psr-4'];
        if (!psr4 || typeof psr4 !== 'object') {
            return;
        }
        for (const [rawPrefix, rawDirs] of Object.entries(psr4 as Record<string, unknown>)) {
            const prefix = normalizePrefix(rawPrefix);
            const dirs = toDirs(rawDirs).map(normalizeDir);
            if (dirs.length === 0) {
                continue;
            }
            const existing = map.get(prefix);
            if (existing) {
                for (const dir of dirs) {
                    if (!existing.dirs.includes(dir)) {
                        existing.dirs.push(dir);
                    }
                }
            } else {
                map.set(prefix, { prefix, dirs, dev });
            }
        }
    };

    const root = data as Record<string, unknown>;
    add(root.autoload, false);
    add(root['autoload-dev'], true);

    return [...map.values()].sort(
        (a, b) => b.prefix.length - a.prefix.length || Number(a.dev) - Number(b.dev),
    );
}

/**
 * Разбирает FQCN (можно через `/` или с ведущим `\`), проверяет идентификаторы.
 */
export function splitFqcn(input: string): ClassInfo {
    const cleaned = input
        .trim()
        .replace(/\//g, '\\')
        .replace(/^\\+/, '')
        .replace(/\\+$/, '');
    if (!cleaned) {
        throw new Error('Имя класса не может быть пустым');
    }
    const parts = cleaned.split('\\');
    for (const part of parts) {
        if (!IDENTIFIER.test(part)) {
            throw new Error(`Некорректный идентификатор: "${part}"`);
        }
    }
    const shortName = parts[parts.length - 1];
    if (RESERVED.has(shortName.toLowerCase())) {
        throw new Error('Зарезервированное имя класса: ' + shortName);
    }
    const namespace = parts.slice(0, -1).join('\\');
    return { namespace, shortName, fqcn: cleaned };
}

export function classInFolder(input: string, ns: string, folder: string, root: string) {
    const relative = splitFqcn(input);
    const info = splitFqcn([ns, relative.fqcn].filter(Boolean).join('\\'));
    const file = path.join(folder, relative.fqcn.replace(/\\/g, '/') + '.php');
    return { info, relativePath: path.relative(root, file).split(path.sep).join('/') };
}

/**
 * Находит путь файла класса относительно корня composer.json по PSR-4.
 * Использует самый специфичный (длинный) совпавший префикс.
 */
export function resolveClassPath(
    fqcn: string,
    entries: Psr4Entry[],
): { relativePath: string; entry: Psr4Entry } | null {
    const cleaned = fqcn.replace(/^\\+/, '');
    for (const entry of entries) {
        if (entry.prefix !== '' && !cleaned.startsWith(entry.prefix)) {
            continue;
        }
        const remainder = entry.prefix === '' ? cleaned : cleaned.slice(entry.prefix.length);
        if (!remainder) {
            continue;
        }
        const relFile = `${remainder.replace(/\\/g, '/')}.php`;
        const dir = entry.dirs[0].replace(/\/+$/, '');
        const relativePath = !dir || dir === '.' ? relFile : `${dir}/${relFile}`;
        return { relativePath, entry };
    }
    return null;
}

/**
 * Обратное преобразование: папка проекта -> неймспейс (по PSR-4).
 * Возвращает null, если папка не входит ни в один PSR-4 каталог.
 */
export function namespaceFromFolder(folderAbs: string, rootAbs: string, entries: Psr4Entry[]): string | null {
    const folder = path.resolve(folderAbs);
    let best: { absDir: string; namespace: string } | null = null;

    for (const entry of entries) {
        for (const dir of entry.dirs) {
            const absDir = path.resolve(rootAbs, dir);
            const rel = path.relative(absDir, folder);
            if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
                continue;
            }
            const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
            const prefixNs = entry.prefix.replace(/\\+$/, '');
            const namespace = [prefixNs, ...parts].filter(Boolean).join('\\');
            if (!best || absDir.length > best.absDir.length) {
                best = { absDir, namespace };
            }
        }
    }

    return best ? best.namespace : null;
}

export function generateClassCode(options: GenerateClassOptions): string {
    const lines: string[] = ['<?php', ''];

    if (options.strictTypes !== false) {
        lines.push('declare(strict_types=1);', '');
    }

    const namespace = (options.namespace ?? '').trim().replace(/^\\+/, '');
    if (namespace) {
        lines.push(`namespace ${namespace};`, '');
    }

    const modifier = options.modifier ?? 'class';
    let declaration = `${modifier} ${options.shortName}`;

    const parent = (options.extends ?? '').trim();
    if (parent) {
        declaration += ` extends ${parent}`;
    }

    const interfaces = (options.implements ?? [])
        .map((item) => item.trim())
        .filter(Boolean);
    if (interfaces.length > 0) {
        declaration += ` implements ${interfaces.join(', ')}`;
    }

    lines.push(declaration, '{', '', '}', '');

    return lines.join('\n');
}
