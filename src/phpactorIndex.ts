import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BUILDER, sourcePaths } from './eloquentCompletion';

const exec = promisify(execFile);

/** Не сбрасываем индекс проекта. Исправляем только запись, указывающую на дубль. */
export async function repairBuilderIndex(root: string, command: string): Promise<boolean> {
    const source = sourcePaths(root, 'Database/Eloquent/Builder').find(file => fs.existsSync(file));
    if (!source) return false;
    const run = async (...args: string[]) => (await exec(command, [...args, '--no-ansi', '-n'], {
        cwd: root, timeout: 10000, maxBuffer: 4 * 1024 * 1024,
    })).stdout;
    const indexedFile = async () => {
        const result = await run('index:query', BUILDER);
        const uri = result.match(/^Path:\s*(file:[^\r\n]+)/m)?.[1];
        return uri && path.normalize(fileURLToPath(uri));
    };
    const current = await indexedFile();
    if (!current || path.relative(source, current) === '') return false;
    if (fs.existsSync(current) && fs.realpathSync(source) === fs.realpathSync(current)) return false;
    await run('index:build', path.relative(root, source));
    return (await indexedFile()) === source;
}
