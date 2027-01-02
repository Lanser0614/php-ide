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

/** Тег и SHA-256 последнего релиза. Те же проверки делает install.sh. */
async function latestRelease(): Promise<{ tag: string; digest: string }> {
    const release = JSON.parse(await run('curl',
        [...CURL, '--max-time', '30', `https://api.github.com/repos/${REPO}/releases/latest`], 120000)) as
        { tag_name?: string; assets?: { name: string; digest?: string | null }[] };
    const tag = release.tag_name ?? '';
    const asset = release.assets?.find(item => item.name === ASSET);
    if (!asset || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('не нашёл стабильный релиз с файлом ' + ASSET);
    const digest = asset.digest?.match(/^sha256:([0-9a-f]{64})$/)?.[1];
    if (!digest) throw new Error('GitHub не вернул SHA-256 релиза');
    return { tag, digest };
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
