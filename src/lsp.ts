import * as vscode from 'vscode';
import type { CompletionItem } from 'vscode';
import { classNamePosition } from './classNames';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { BuiltinPhpCompletionProvider } from './completion';
import { BUILDER } from './eloquentCompletion';
import { isContractDiagnostic, isFalseContractError } from './laravelContracts';
import { phpProjectFolders, phpProjectFor, laravelProjectFor } from './laravelProject';
import { PhpactorCommands } from './phpactorCommands';
import { repairBuilderIndex } from './phpactorIndex';
import { definitionMiddleware } from './usages';
import { spawn } from 'node:child_process';
import {
    LanguageClient,
    LanguageClientOptions,
    ServerOptions,
    SymbolInformation,
    SymbolKind,
} from 'vscode-languageclient/node';

const clients: LanguageClient[] = [];
const phpactors = new Map<string, LanguageClient>();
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
function findBinary(command: string, root: string): string | undefined {
    if (path.isAbsolute(command)) {
        return fs.existsSync(command) ? command : undefined;
    }
    if (command.includes('/') || command.includes(path.sep)) {
        const resolved = path.resolve(root, command);
        if (fs.existsSync(resolved)) return resolved;
        // Сохраняем поддержку общего инструментария в корне монорепозитория.
        const workspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root))?.uri.fsPath;
        if (!workspace || workspace === root) return undefined;
        const shared = path.resolve(workspace, command);
        return fs.existsSync(shared) ? shared : undefined;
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
        return new Promise((resolve, reject) => {
            child.on('error', (error) => {
                log(label + ': ' + error.message);
                reject(error);
            });
            child.once('spawn', () => resolve(child));
        });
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

function phpactorMiddleware(
    folder: vscode.WorkspaceFolder, command: string, provider: BuiltinPhpCompletionProvider,
    restart: () => Promise<void>, symbols: (query: string) => Promise<string[]>,
): LanguageClientOptions['middleware'] {
    let checking = false;
    let lastCheck = 0;
    const versions = new Map<string, number>();
    return {
        ...definitionMiddleware,
        async provideCompletionItem(document, position, context, token, next) {
            // start() может завершиться до регистрации провайдера в окне редактора.
            // Передаём ему подсказки только с первого фактического запроса.
            provider.phpactor.add(folder.uri.toString());
            const [native, extra] = await Promise.all([
                next(document, position, context, token),
                provider.provideCompletionItems(document, position, token, context, true, symbols),
            ]);
            if (token.isCancellationRequested) return native;
            // Список классов зависит от длины слова, поэтому просим запросить его заново при вводе.
            const typing = classNamePosition(document.getText().slice(0, document.offsetAt(position)));
            const done = (items: CompletionItem[]) => typing ? { items, isIncomplete: true } : items;
            if (!extra?.length) return typing && native ? done(Array.isArray(native) ? native : native.items) : native;
            if (!native) return done(extra);
            const items = Array.isArray(native) ? native : native.items;
            const labels = new Set(items.map(item =>
                (typeof item.label === 'string' ? item.label : item.label.label).split('(')[0].trim().toLowerCase()));
            for (const item of extra) {
                const label = typeof item.label === 'string' ? item.label : item.label.label;
                if (!labels.has(label.toLowerCase())) items.push(item);
            }
            return typing ? done(items) : native;
        },
        handleDiagnostics(uri, diagnostics, next) {
            // Реальная ошибка остаётся видимой. Сервер сам обновит диагностику после переиндексации.
            const key = uri.toString();
            const version = (versions.get(key) ?? 0) + 1;
            versions.set(key, version);
            if (diagnostics.some(d => isContractDiagnostic(d.message))) {
                // Скрываем только методы, которые нашлись в классе-реализации установленного Laravel.
                const root = (laravelProjectFor(uri) ?? folder).uri.fsPath;
                void Promise.all(diagnostics.map(d => isFalseContractError(root, d.message)))
                    .catch(() => diagnostics.map(() => false))
                    .then(hidden => {
                        if (versions.get(key) === version) next(uri, diagnostics.filter((_, i) => !hidden[i]));
                    });
            } else {
                next(uri, diagnostics);
            }
            if (checking || Date.now() - lastCheck < 60000) return;
            if (!diagnostics.some(d => d.source === 'phpactor' &&
                d.message.includes('does not exist on class "' + BUILDER + '<'))) return;
            checking = true;
            lastCheck = Date.now();
            void repairBuilderIndex(folder.uri.fsPath, command).then(async repaired => {
                if (!repaired) return;
                log('Phpactor: восстановлен индекс Eloquent Builder (' + folder.name + ')');
                await restart();
            }).catch((error: Error) => log('Phpactor: ошибка проверки индекса: ' + error.name))
                .finally(() => { checking = false; });
        },
    };
}

/** В смешанном workspace корневой Phpactor не должен отвечать за вложенные приложения. */
function phpPatterns(root: string, projects: string[]): string[] {
    const base = root.split(path.sep).join('/').replace(/\/$/, '').replace(/[[\]{}*?]/g, '[$&]');
    const nested = projects.filter(child => child.startsWith(root + path.sep));
    if (!nested.length) return [base + '/**/*.php'];
    const patterns = [base + '/*.php'];
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (error) {
        log('Не удалось прочитать папку для LSP: ' + (error as Error).message);
        return patterns;
    }
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(root, entry.name);
        if (!nested.includes(dir)) patterns.push(...phpPatterns(dir, nested));
    }
    return patterns;
}

function phpactorFor(uri: vscode.Uri): LanguageClient | undefined {
    const project = phpProjectFor(uri);
    const client = project && phpactors.get(project.uri.toString());
    return client?.isRunning() ? client : undefined;
}

export function isPhpactorRunning(uri: vscode.Uri): boolean {
    return !!phpactorFor(uri);
}

export async function startLanguageServers(
    context: vscode.ExtensionContext, provider: BuiltinPhpCompletionProvider,
): Promise<void> {
    const folders = phpProjectFolders();
    const roots = folders.map(folder => folder.uri.fsPath);
    const commands = new PhpactorCommands(phpactorFor);
    context.subscriptions.push(commands);
    for (const folder of folders) {
        const config = vscode.workspace.getConfiguration('phpIde', folder.uri);
        const root = folder.uri.fsPath;
        const documentSelector = phpPatterns(root, roots).map(pattern => ({ scheme: 'file', pattern }));
        const key = folder.uri.toString();
        if (config.get<boolean>('phpactor.enabled', true)) {
            const command = findBinary(config.get<string>('phpactor.path', 'phpactor'), root);
            if (command) {
                const name = 'phpactor (' + folder.name + ')';
                try {
                    if (await repairBuilderIndex(root, command)) log(name + ': восстановлен индекс Eloquent Builder');
                } catch (error) {
                    log(name + ': индекс Builder пока недоступен (' + (error as Error).name + ')');
                }
                const client: LanguageClient = new LanguageClient(
                    'phpIde.phpactor', 'PHP IDE ' + name,
                    createServerOptions(command, ['language-server'], root, name),
                    {
                        documentSelector, workspaceFolder: folder,
                        middleware: phpactorMiddleware(folder, command, provider, async () => {
                            if (client.isRunning() && clients.includes(client)) await client.restart();
                        }, async query => {
                            const found = await client.sendRequest<SymbolInformation[] | null>('workspace/symbol', { query });
                            return (found ?? []).filter(item => item.kind === SymbolKind.Class).map(item => item.name);
                        }),
                    },
                );
                context.subscriptions.push(client.onDidChangeState(() => {
                    if (!client.isRunning()) provider.phpactor.delete(key);
                }));
                phpactors.set(key, client);
                commands.attach(client);
                if (await safeStart(client, name)) clients.push(client);
            } else {
                log('phpactor не найден. Установите: composer global require phpactor/phpactor');
            }
        } else {
            log('phpactor отключён настройкой phpIde.phpactor.enabled (' + folder.name + ')');
        }

        if (!config.get<boolean>('laravelLsp.enabled', true) || !fs.existsSync(path.join(root, 'artisan'))) continue;
        const command = findBinary(config.get<string>('laravelLsp.path', 'laravel-lsp'), root);
        if (!command) {
            log('laravel-lsp не найден. Установите: composer global require laravel/lsp');
            continue;
        }
        const name = 'laravel-lsp (' + folder.name + ')';
        const client = new LanguageClient(
            'phpIde.laravelLsp', 'PHP IDE ' + name,
            createServerOptions(command, [], root, name),
            {
                documentSelector, workspaceFolder: folder,
                middleware: definitionMiddleware,
                initializationOptions: {
                    phpEnvironment: resolveLaravelPhpEnvironment(config),
                    memoryLimit: config.get<string>('laravelLsp.memoryLimit', '512M'),
                },
            },
        );
        if (await safeStart(client, name)) clients.push(client);
    }
}

export async function stopLanguageServers(): Promise<void> {
    const running = clients.splice(0);
    await Promise.allSettled(running.map((client) => client.stop()));
}
