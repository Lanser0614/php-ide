import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { spawn } from 'node:child_process';
import {
    LanguageClient,
    LanguageClientOptions,
    ServerOptions,
} from 'vscode-languageclient/node';

const clients: LanguageClient[] = [];
let output: vscode.OutputChannel | undefined;

function log(message: string): void {
    if (!output) {
        output = vscode.window.createOutputChannel('PHP IDE');
    }
    output.appendLine(message);
}

function searchPath(command: string): string | undefined {
    const pathEnv = process.env.PATH ?? '';
    const isWindows = process.platform === 'win32';
    const extensions = isWindows
        ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
        : [''];
    const hasExtension = isWindows && path.extname(command) !== '';

    for (const dir of pathEnv.split(path.delimiter)) {
        if (!dir) {
            continue;
        }
        const candidates = hasExtension
            ? [path.join(dir, command)]
            : extensions.map((ext) => path.join(dir, command + ext));
        for (const candidate of candidates) {
            try {
                fs.accessSync(candidate, fs.constants.X_OK);
                return candidate;
            } catch {
                // пробуем следующий
            }
        }
    }
    return undefined;
}

function candidateNames(command: string): string[] {
    if (process.platform !== 'win32' || path.extname(command) !== '') {
        return [command];
    }
    return [command, `${command}.exe`, `${command}.cmd`, `${command}.bat`];
}

function composerGlobalBinDirs(): string[] {
    const dirs: string[] = [];
    const composerHome = process.env.COMPOSER_HOME;
    if (composerHome) {
        dirs.push(path.join(composerHome, 'vendor', 'bin'));
    }
    if (process.platform === 'win32') {
        const appData = process.env.APPDATA;
        if (appData) {
            dirs.push(path.join(appData, 'Composer', 'vendor', 'bin'));
        }
    } else {
        const home = os.homedir();
        dirs.push(path.join(home, '.config', 'composer', 'vendor', 'bin'));
        dirs.push(path.join(home, '.composer', 'vendor', 'bin'));
    }
    return dirs;
}

function extraBinDirs(): string[] {
    const dirs = composerGlobalBinDirs();
    if (process.platform !== 'win32') {
        const home = os.homedir();
        dirs.push(path.join(home, '.local', 'bin'), path.join(home, 'bin'));
    } else {
        dirs.push(path.join(os.homedir(), 'scoop', 'shims'));
    }
    return dirs;
}

/**
 * Ищет бинарь: абсолютный путь -> PATH -> глобальный bin-dir Composer и ~/.local/bin.
 * Возвращает найденный путь или undefined.
 */
function findBinary(command: string): string | undefined {
    if (path.isAbsolute(command)) {
        return fs.existsSync(command) ? command : undefined;
    }
    if (command.includes('/') || command.includes(path.sep)) {
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
        const resolved = path.resolve(root, command);
        return fs.existsSync(resolved) ? resolved : undefined;
    }

    const fromPath = searchPath(command);
    if (fromPath) {
        return fromPath;
    }

    for (const dir of extraBinDirs()) {
        for (const name of candidateNames(command)) {
            const candidate = path.join(dir, name);
            try {
                fs.accessSync(candidate, fs.constants.X_OK);
                return candidate;
            } catch {
                // пробуем следующий
            }
        }
    }
    return undefined;
}

/**
 * vscode-languageclient для Executable-опций с transport: stdio сам добавляет
 * аргумент `--stdio`, которого нет ни у phpactor, ни у laravel-lsp.
 * Поэтому запускаем процесс сами и отдаём клиенту готовый ChildProcess.
 */
function createServerOptions(command: string, args: string[], cwd: string, label: string): ServerOptions {
    return () => {
        const child = spawn(command, args, {
            cwd,
            env: process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString().trim();
            if (text) {
                log(`${label}: ${text}`);
            }
        });
        return Promise.resolve(child);
    };
}

/**
 * Окружение PHP для Laravel LSP. Если наша настройка оставлена в значении auto,
 * уважаем настройку официального расширения laravel/vs-code-extension
 * (`Laravel.phpEnvironment`), чтобы не запускать Sail, когда проект настроен на local.
 */
function resolveLaravelPhpEnvironment(config: vscode.WorkspaceConfiguration): string {
    const own = config.get<string>('laravelLsp.phpEnvironment', 'auto');
    if (own && own !== 'auto') {
        return own;
    }
    const fromOfficial = vscode.workspace.getConfiguration('Laravel').get<string>('phpEnvironment');
    return fromOfficial || own || 'auto';
}

async function safeStart(client: LanguageClient, name: string): Promise<boolean> {
    try {
        await client.start();
        log(`${name}: запущен`);
        return true;
    } catch (error) {
        const message = (error as Error).message;
        log(`${name}: ошибка запуска: ${message}`);
        void vscode.window.showWarningMessage(`PHP IDE: не удалось запустить ${name}: ${message}`);
        return false;
    }
}

/**
 * Запускает доступные LSP-серверы.
 * Возвращает true, если удалось запустить хотя бы один экземпляр phpactor.
 */
export async function startLanguageServers(_context: vscode.ExtensionContext): Promise<boolean> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
        return false;
    }

    const config = vscode.workspace.getConfiguration('phpIde');
    const phpSelector = [{ scheme: 'file', pattern: '**/*.php' }];
    let phpactorStarted = false;

    // 1. Общий PHP language server (автодополнение классов/методов/функций).
    if (config.get<boolean>('phpactor.enabled', true)) {
        const configured = config.get<string>('phpactor.path', 'phpactor');
        const command = findBinary(configured);
        if (command) {
            for (const folder of folders) {
                const serverOptions = createServerOptions(
                    command,
                    ['language-server'],
                    folder.uri.fsPath,
                    `phpactor (${folder.name})`,
                );
                const clientOptions: LanguageClientOptions = {
                    documentSelector: phpSelector,
                    workspaceFolder: folder,
                };
                const client = new LanguageClient(
                    'phpIde.phpactor',
                    `PHP IDE phpactor (${folder.name})`,
                    serverOptions,
                    clientOptions,
                );
                if (await safeStart(client, `phpactor (${folder.name})`)) {
                    clients.push(client);
                    phpactorStarted = true;
                }
            }
        } else {
            log(`phpactor не найден (${configured}). Установите: composer global require phpactor/phpactor`);
        }
    }

    // 2. Laravel LSP — framework-aware автодополнение (только для Laravel-проектов).
    if (config.get<boolean>('laravelLsp.enabled', true)) {
        const configured = config.get<string>('laravelLsp.path', 'laravel-lsp');
        const command = findBinary(configured);
        const laravelFolders = folders.filter((folder) =>
            fs.existsSync(path.join(folder.uri.fsPath, 'artisan')),
        );
        if (laravelFolders.length > 0) {
            if (command) {
                for (const folder of laravelFolders) {
                    const serverOptions = createServerOptions(
                        command,
                        [],
                        folder.uri.fsPath,
                        `laravel-lsp (${folder.name})`,
                    );
                    const clientOptions: LanguageClientOptions = {
                        documentSelector: phpSelector,
                        workspaceFolder: folder,
                        initializationOptions: {
                            phpEnvironment: resolveLaravelPhpEnvironment(config),
                            memoryLimit: config.get<string>('laravelLsp.memoryLimit', '512M'),
                        },
                    };
                    const client = new LanguageClient(
                        'phpIde.laravelLsp',
                        `PHP IDE Laravel LSP (${folder.name})`,
                        serverOptions,
                        clientOptions,
                    );
                    if (await safeStart(client, `laravel-lsp (${folder.name})`)) {
                        clients.push(client);
                    }
                }
            } else {
                log(`laravel-lsp не найден (${configured}). Установите: composer global require laravel/lsp`);
            }
        }
    }

    return phpactorStarted;
}

export async function stopLanguageServers(): Promise<void> {
    const running = clients.splice(0);
    await Promise.allSettled(running.map((client) => client.stop()));
}
