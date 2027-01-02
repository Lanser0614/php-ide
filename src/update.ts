import * as vscode from 'vscode';
import * as cp from 'node:child_process';
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { vsixIdentity } from './vsix';

const REPO = 'Lanser0614/php-ide';
const EXTENSION = 'local.php-ide';
const ASSET = 'php-ide.vsix';
const MANIFEST = 'php-ide.json';
const CURL = ['--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '15', '--retry', '2', '-fsSL'];

function run(command: string, args: string[], timeout: number): Promise<string> {
    return new Promise((resolve, reject) => {
        cp.execFile(command, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
            if (!error) return resolve(stdout);
            if (error.code as unknown === 'ENOENT') return reject(new Error('команда не найдена: ' + command));
            reject(new Error(error.killed ? `${command} не ответил за ${timeout / 1000} с`
                : `${command} завершился с кодом ${error.code}: ${stderr.trim().slice(0, 300)}`));
        });
    });
}

/**
 * Версия и SHA-256 последнего релиза из файла, который публикует release.yml.
 * GitHub API не используем: без авторизации он отвечает 403 после 60 запросов в час с одного IP.
 */
async function latestRelease(): Promise<{ tag: string; digest: string }> {
    const text = await run('curl',
        [...CURL, '--max-time', '30', `https://github.com/${REPO}/releases/latest/download/${MANIFEST}`], 120000);
    let release: { version?: unknown; sha256?: unknown };
    try {
        release = JSON.parse(text) as typeof release;
    } catch {
        throw new Error('не удалось прочитать ' + MANIFEST);
    }
    const { version, sha256 } = release;
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)
        || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error('в ' + MANIFEST + ' нет версии или SHA-256');
    }
    return { tag: 'v' + version, digest: sha256 };
}

async function update(profile: string): Promise<string> {
    const { tag, digest } = await latestRelease();
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'php-ide-update-'));
    try {
        const vsix = path.join(folder, ASSET);
        await run('curl', [...CURL, '--max-time', '300', '-o', vsix,
            `https://github.com/${REPO}/releases/download/${tag}/${ASSET}`], 960000);
        const data = await fs.promises.readFile(vsix);
        if (createHash('sha256').update(data).digest('hex') !== digest) throw new Error('не совпала контрольная сумма ' + ASSET);
        const { id, version } = vsixIdentity(data);
        if (id !== EXTENSION || 'v' + version !== tag) throw new Error(`неожиданное расширение или версия: ${id}@${version}`);
        await run(process.env.CODE_BIN || 'code', ['--profile', profile, '--install-extension', vsix, '--force'], 180000);
        return version;
    } finally {
        await fs.promises.rm(folder, { recursive: true, force: true });
    }
}

/** Команда php-ide-update: скачивает последний релиз, проверяет его и устанавливает в профиль. */
export function registerUpdateCommand(): vscode.Disposable {
    return vscode.commands.registerCommand('php-ide-update', async () => {
        const profile = vscode.workspace.getConfiguration('phpIde').get<string>('update.profile', 'PHP Laravel developer');
        let version: string;
        try {
            version = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'PHP IDE: скачиваю и устанавливаю обновление…' },
                () => update(profile),
            );
        } catch (error) {
            void vscode.window.showErrorMessage('PHP IDE: не удалось обновить — ' + (error as Error).message);
            return;
        }
        const reload = 'Перезагрузить окно';
        const choice = await vscode.window.showInformationMessage(`PHP IDE обновлён до версии ${version}.`, reload);
        if (choice === reload) {
            await vscode.commands.executeCommand('workbench.action.reloadWindow');
        }
    });
}
