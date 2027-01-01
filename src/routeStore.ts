import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LaravelRoute, actionKey, attachLocations, parseRouteList, scanRouteFile, splitCommand } from './routes';

const exec = promisify(execFile);
const ROUTE_SOURCES = /[\\/](?:routes|Routes|Providers)[\\/]|[\\/]bootstrap[\\/]app\.php$/;

export interface RouteState {
    routes: LaravelRoute[];
    loading: boolean;
    /** Почему показан запасной список из файлов. */
    error?: string;
}

interface Project extends RouteState { version: number; ready?: Promise<void> }

export function laravelFolders(): vscode.WorkspaceFolder[] {
    return (vscode.workspace.workspaceFolders ?? []).filter(folder =>
        folder.uri.scheme === 'file' && fs.existsSync(path.join(folder.uri.fsPath, 'artisan')));
}

/** Роуты каждого Laravel-проекта окна. Загружаются при первом обращении. */
export class RouteStore implements vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChange = this.changed.event;
    private readonly projects = new Map<string, Project>();
    private readonly watcher = vscode.workspace.createFileSystemWatcher('**/*.php');
    private readonly timers = new Map<string, NodeJS.Timeout>();

    constructor() {
        const touched = (uri: vscode.Uri) => {
            const folder = vscode.workspace.getWorkspaceFolder(uri);
            const key = folder?.uri.toString();
            if (!folder || !key || !this.projects.has(key) || /[\\/]vendor[\\/]/.test(uri.fsPath) || !ROUTE_SOURCES.test(uri.fsPath)) return;
            clearTimeout(this.timers.get(key));
            this.timers.set(key, setTimeout(() => void this.refresh(folder), 500));
        };
        this.watcher.onDidCreate(touched);
        this.watcher.onDidChange(touched);
        this.watcher.onDidDelete(touched);
    }

    state(folder: vscode.WorkspaceFolder): RouteState {
        return this.project(folder);
    }

    /** Ждёт чтения файлов; ответ artisan придёт позже через onDidChange. */
    async routes(folder: vscode.WorkspaceFolder): Promise<LaravelRoute[]> {
        const project = this.project(folder);
        await project.ready;
        return project.routes;
    }

    async forAction(folder: vscode.WorkspaceFolder, controller: string, method: string): Promise<LaravelRoute[]> {
        const key = actionKey(controller, method);
        return (await this.routes(folder)).filter(route =>
            route.controller && route.method && actionKey(route.controller, route.method) === key);
    }

    async refresh(folder: vscode.WorkspaceFolder): Promise<void> {
        const project = this.projects.get(folder.uri.toString());
        if (!project) return void this.project(folder);
        await this.load(folder, project);
    }

    private project(folder: vscode.WorkspaceFolder): Project {
        const key = folder.uri.toString();
        let project = this.projects.get(key);
        if (!project) {
            project = { routes: [], loading: true, version: 0 };
            this.projects.set(key, project);
            void this.load(folder, project);
        }
        return project;
    }

    private async load(folder: vscode.WorkspaceFolder, project: Project): Promise<void> {
        const version = ++project.version;
        project.loading = true;
        const scanning = this.scan(folder);
        // До первого ответа artisan показываем то, что прочитали из файлов.
        const ready = scanning.then(({ routes }) => {
            if (project.version === version && !project.routes.length) project.routes = withApiPrefix(routes);
        });
        project.ready ??= ready;
        await ready;
        this.changed.fire();
        const { routes, mentions } = await scanning;
        let result: LaravelRoute[];
        let error: string | undefined;
        try {
            result = attachLocations(await this.artisan(folder), routes).map(route =>
                route.location || !route.controller ? route
                    : { ...route, location: mentions.get(route.controller.split('\\').pop()!) });
        } catch (reason) {
            error = errorText(reason);
            result = withApiPrefix(routes);
        }
        // Пока artisan работал, могли запросить обновление ещё раз.
        if (project.version !== version) return;
        Object.assign(project, { routes: result, error, loading: false });
        this.changed.fire();
    }

    private async artisan(folder: vscode.WorkspaceFolder): Promise<LaravelRoute[]> {
        const command = vscode.workspace.getConfiguration('phpIde', folder.uri).get<string>('artisan.command') || 'php artisan';
        const [file, ...args] = splitCommand(command);
        const { stdout } = await exec(file, [...args, 'route:list', '--json', '--no-ansi'], {
            cwd: folder.uri.fsPath, timeout: 60000, maxBuffer: 64 * 1024 * 1024,
        });
        return parseRouteList(stdout);
    }

    private async scan(folder: vscode.WorkspaceFolder) {
        const files = await vscode.workspace.findFiles(
            new vscode.RelativePattern(folder, '**/{routes,Routes}/**/*.php'), '**/{vendor,node_modules,storage}/**');
        const routes: LaravelRoute[] = [];
        /** Запасная строка для роутов, которые не удалось разобрать: первое упоминание контроллера. */
        const mentions = new Map<string, { file: string; line: number }>();
        for (const uri of files.sort((a, b) => a.fsPath.localeCompare(b.fsPath))) {
            try {
                const source = await fs.promises.readFile(uri.fsPath, 'utf8');
                const file = path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep).join('/');
                routes.push(...scanRouteFile(file, source));
                source.split('\n').forEach((text, line) => {
                    for (const match of text.matchAll(/(\w+)::class/g)) {
                        if (!mentions.has(match[1])) mentions.set(match[1], { file, line });
                    }
                });
            } catch (error) {
                console.warn('PHP IDE: не удалось прочитать ' + uri.fsPath, error);
            }
        }
        return { routes, mentions };
    }

    dispose(): void {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.watcher.dispose();
        this.changed.dispose();
    }
}

/** Без artisan полагаемся на соглашение Laravel: routes/api.php подключается с префиксом /api. */
function withApiPrefix(routes: LaravelRoute[]): LaravelRoute[] {
    return routes.map(route => route.location?.file === 'routes/api.php'
        ? { ...route, uri: ('/api' + route.uri).replace(/\/$/, '') } : route);
}

function errorText(reason: unknown): string {
    const error = reason as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
    if (error.code === 'ENOENT') return 'Команда не найдена: ' + (error.path ?? error.message);
    if (error.killed) return 'artisan не ответил за 60 секунд';
    return (error.stderr?.trim() || error.stdout?.trim() || error.message).replace(/\s+/g, ' ').slice(0, 300);
}

export async function openLocation(folder: vscode.WorkspaceFolder, location: { file: string; line: number }): Promise<void> {
    const uri = vscode.Uri.file(path.resolve(folder.uri.fsPath, location.file));
    const position = new vscode.Position(location.line, 0);
    await vscode.window.showTextDocument(uri, { selection: new vscode.Range(position, position) });
}
