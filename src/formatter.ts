import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { laravelProjectFor } from './laravelProject';
import { CONFIG_NAME, isExcluded, pintConfig, runPint } from './pint';
import { splitCommand } from './routes';

function pintCommand(root: string, scope: vscode.Uri, bundled: string): string[] {
    const custom = vscode.workspace.getConfiguration('phpIde', scope).get<string>('pint.command');
    if (custom) return splitCommand(custom);
    const local = path.join(root, 'vendor', 'bin', 'pint');
    // Через php, потому что в Windows vendor/bin/pint не запускается напрямую.
    // Версия проекта важнее: она же работает в терминале и CI.
    return ['php', fs.existsSync(local) ? local : bundled];
}

function projectRoot(uri: vscode.Uri): string | undefined {
    return (laravelProjectFor(uri) ?? vscode.workspace.getWorkspaceFolder(uri))?.uri.fsPath;
}

/** Форматирование PHP через Laravel Pint и команда создания pint.json. */
export function registerFormatter(context: vscode.ExtensionContext): vscode.Disposable {
    const defaults = path.join(context.extensionPath, 'config', CONFIG_NAME);
    const bundled = path.join(context.extensionPath, 'bin', 'pint.phar');
    let warned = false;
    return vscode.Disposable.from(
        vscode.languages.registerDocumentFormattingEditProvider({ scheme: 'file', language: 'php' }, {
            async provideDocumentFormattingEdits(document, _options, token) {
                const root = projectRoot(document.uri);
                if (!root) return [];
                const text = document.getText();
                try {
                    const config = pintConfig(root, defaults);
                    if (isExcluded(config, root, document.uri.fsPath)) return [];
                    const command = pintCommand(root, document.uri, bundled);
                    const result = await runPint(command, root, config, path.basename(document.uri.fsPath), text);
                    if (token.isCancellationRequested || result === text) return [];
                    return [vscode.TextEdit.replace(new vscode.Range(document.positionAt(0), document.positionAt(text.length)), result)];
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                        // При каждом сохранении не повторяем.
                        if (!warned) void vscode.window.showWarningMessage('PHP IDE: для форматирования нужен PHP 8.2 или новее, команда php не найдена.');
                        warned = true;
                        return [];
                    }
                    // Незаконченный код сохраняют часто, поэтому показываем ошибку ненавязчиво.
                    vscode.window.setStatusBarMessage('$(warning) Pint: ' + (error as Error).message, 8000);
                    return [];
                }
            },
        }),
        vscode.commands.registerCommand('phpIde.createPintConfig', async () => {
            const active = vscode.window.activeTextEditor?.document.uri;
            const root = (active && projectRoot(active)) ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!root) {
                void vscode.window.showInformationMessage('PHP IDE: откройте папку проекта.');
                return;
            }
            const file = path.join(root, CONFIG_NAME);
            try {
                await fs.promises.copyFile(defaults, file, fs.constants.COPYFILE_EXCL);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                    void vscode.window.showErrorMessage('PHP IDE: не удалось создать pint.json — ' + (error as Error).message);
                    return;
                }
            }
            await vscode.window.showTextDocument(vscode.Uri.file(file));
        }),
    );
}
