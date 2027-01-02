import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';

export const CONFIG_NAME = 'pint.json';

/** Правила проекта. Без них Pint берёт свой стандартный набор: так результат совпадает с vendor/bin/pint. */
export function pintConfig(root: string): string | undefined {
    const own = path.join(root, CONFIG_NAME);
    return fs.existsSync(own) ? own : undefined;
}

/** Pint, установленный в проекте. */
export function projectPint(root: string): string | undefined {
    const local = path.join(root, 'vendor', 'bin', 'pint');
    return fs.existsSync(local) ? local : undefined;
}

function wildcard(pattern: string): RegExp {
    return new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
}

/** Учитывает exclude, notName и notPath из pint.json: сам Pint не видит настоящий путь временного файла. */
export function isExcluded(config: string | undefined, root: string, file: string): boolean {
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (/(?:^|\/)(?:vendor|node_modules)\/|^(?:storage|bootstrap\/cache)\//.test(relative) || relative.endsWith('.blade.php')) return true;
    if (!config) return false;
    const { exclude, notName, notPath } = JSON.parse(fs.readFileSync(config, 'utf8')) as Record<string, unknown>;
    const list = (value: unknown) => [value ?? []].flat().filter((item): item is string => typeof item === 'string');
    return list(exclude).some(item => relative.startsWith(item.replace(/^\.?\/|\/$/g, '') + '/'))
        || list(notName).some(item => wildcard(item).test(path.basename(file)))
        || list(notPath).some(item => relative.includes(item) || wildcard(item).test(relative));
}

/** Форматирует текст через временную копию, чтобы не менять файл на диске в обход редактора. */
export async function runPint(command: string[], root: string, config: string | undefined, name: string, text: string): Promise<string> {
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'php-ide-pint-'));
    const file = path.join(folder, name);
    try {
        await fs.promises.writeFile(file, text);
        await new Promise<void>((resolve, reject) => {
            execFile(command[0], [...command.slice(1), ...(config ? ['--config=' + config] : []), '--no-interaction', '--format=json', file],
                { cwd: root, timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
                    if (!error) return resolve();
                    if (error.code as unknown === 'ENOENT') return reject(error);
                    const message = stdout.match(/"message":\s*"((?:[^"\\]|\\.)*)"/)?.[1];
                    reject(new Error(message ? JSON.parse(`"${message}"`) as string
                        : error.killed ? 'Pint не ответил за 30 секунд' : (stderr.trim() || stdout.trim() || error.message).slice(0, 300)));
                });
        });
        return await fs.promises.readFile(file, 'utf8');
    } finally {
        await fs.promises.rm(folder, { recursive: true, force: true });
    }
}
