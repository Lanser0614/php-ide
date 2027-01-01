import * as vscode from 'vscode';
import * as cp from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';

const RELEASE_URL = 'https://github.com/Lanser0614/php-ide/releases/latest/download/php-ide.vsix';

function spawn(command: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = cp.spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString();
        });
        child.on('error', (error) => reject(error));
        child.on('close', (code) => {
            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`${command} ${args.join(' ')} завершился с кодом ${code}: ${stderr.trim()}`));
            }
        });
    });
}

/**
 * Команда «PHP IDE: Проверить обновления» — качает последний релиз с GitHub
 * и обновляет расширение через CLI `code --install-extension ... --force`.
 */
export function registerUpdateCommand(): vscode.Disposable {
    return vscode.commands.registerCommand('php-ide-update', async () => {
        const profile = vscode.workspace.getConfiguration('phpIde').get<string>('update.profile', 'PHP Laravel developer');
        const vsix = path.join(os.tmpdir(), `php-ide-${Date.now()}.vsix`);
        try {
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'PHP IDE: скачиваю и устанавливаю обновление…' },
                async () => {
                    await spawn('curl', ['-fsSL', '-o', vsix, RELEASE_URL]);
                    await spawn('code', ['--profile', profile, '--install-extension', vsix, '--force']);
                },
            );
        } catch (error) {
            void vscode.window.showErrorMessage('PHP IDE: не удалось обновить — ' + (error as Error).message);
            return;
        } finally {
            try {
                fs.unlinkSync(vsix);
            } catch {
                // файл уже удалён или не создан
            }
        }
        const reload = 'Перезагрузить окно';
        const choice = await vscode.window.showInformationMessage('PHP IDE обновлён до последней версии.', reload);
        if (choice === reload) {
            await vscode.commands.executeCommand('workbench.action.reloadWindow');
        }
    });
}
