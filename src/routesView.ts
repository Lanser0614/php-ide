import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { parsePsr4 } from './classGenerator';
import { openController } from './routeDefinition';
import { RouteStore, laravelFolders, openLocation } from './routeStore';
import { LaravelRoute, routeTitle } from './routes';

interface Entry { folder: vscode.WorkspaceFolder; route: LaravelRoute }

const actionText = (route: LaravelRoute) => route.controller
    ? route.controller.split('\\').pop() + (route.method === '__invoke' ? '' : '@' + route.method) : 'Замыкание';
/** Роут пакета: замыкание из vendor или контроллер вне пространств имён проекта, не упомянутый в его файлах роутов. */
function vendorFilter(folder: vscode.WorkspaceFolder): (route: LaravelRoute) => boolean {
    let prefixes = ['App\\'];
    try {
        prefixes = parsePsr4(fs.readFileSync(path.join(folder.uri.fsPath, 'composer.json'), 'utf8')).map(entry => entry.prefix);
    } catch {
        // Без composer.json остаётся стандартное пространство имён Laravel.
    }
    return route => route.location ? /(?:^|\/)vendor\//.test(route.location.file)
        : Boolean(route.controller && !prefixes.some(prefix => route.controller!.startsWith(prefix)));
}

async function openEntry({ folder, route }: Entry, target: 'controller' | 'route'): Promise<void> {
    if (target === 'controller' && route.controller && route.method &&
        await openController(folder.uri.fsPath, route.controller, route.method)) return;
    if (route.location) await openLocation(folder, route.location);
    else void vscode.window.showInformationMessage('PHP IDE: файл этого роута не найден.');
}

class RoutesView implements vscode.WebviewViewProvider {
    private view: vscode.WebviewView | undefined;
    private entries: Entry[] = [];

    constructor(private readonly extensionUri: vscode.Uri, private readonly store: RouteStore) {}

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        const media = vscode.Uri.joinPath(this.extensionUri, 'media');
        view.webview.options = { enableScripts: true, localResourceRoots: [media] };
        view.webview.onDidReceiveMessage((message: { type: string; id: number; target: 'controller' | 'route' }) => {
            if (message.type === 'ready') this.update();
            if (message.type === 'settings') void vscode.commands.executeCommand('workbench.action.openSettings', 'phpIde.artisan.command');
            const entry = message.type === 'open' ? this.entries[message.id] : undefined;
            if (entry) void openEntry(entry, message.target);
        });
        view.onDidDispose(() => { this.view = undefined; });
        const nonce = randomBytes(16).toString('hex');
        const asset = (name: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, name));
        view.webview.html = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${asset('routes.css')}"></head><body>
<header>
<input id="search" type="text" placeholder="URI, имя, контроллер, middleware" aria-label="Поиск роутов" spellcheck="false">
<div id="methods" role="group" aria-label="HTTP-методы"></div>
<label><input id="vendor" type="checkbox"> Показывать роуты пакетов</label>
<div id="status" role="status"></div>
</header>
<div id="list"></div>
<script nonce="${nonce}" src="${asset('routes.js')}"></script></body></html>`;
    }

    update(): void {
        if (!this.view) return;
        const folders = laravelFolders();
        const states = folders.map(folder => this.store.state(folder));
        this.entries = folders.flatMap((folder, i) => states[i].routes.map(route => ({ folder, route })));
        const vendor = new Map(folders.map(folder => [folder, vendorFilter(folder)]));
        void this.view.webview.postMessage({
            loading: states.some(state => state.loading),
            error: states.map(state => state.error).find(Boolean),
            routes: this.entries.map(({ folder, route }, id) => {
                const action = (folders.length > 1 ? folder.name + ' · ' : '') + actionText(route);
                const file = route.location && `${route.location.file}:${route.location.line + 1}`;
                return {
                    id, methods: route.methods, uri: route.uri, name: route.name, controller: Boolean(route.controller), action, file,
                    vendor: vendor.get(folder)!(route),
                    title: [routeTitle(route), route.controller, route.middleware.length && 'middleware: ' + route.middleware.join(', '), file]
                        .filter(Boolean).join('\n'),
                    text: [route.uri, route.name, route.controller, action, ...route.middleware].join(' ').toLowerCase(),
                };
            }),
        });
    }
}

/** Вкладка «Laravel Routes» и быстрый поиск роутов из палитры. */
export function registerRoutesView(context: vscode.ExtensionContext, store: RouteStore): vscode.Disposable {
    const view = new RoutesView(context.extensionUri, store);
    const setContext = () => void vscode.commands.executeCommand('setContext', 'phpIde.isLaravel', laravelFolders().length > 0);
    setContext();
    return vscode.Disposable.from(
        vscode.window.registerWebviewViewProvider('phpIde.routes', view),
        store.onDidChange(() => view.update()),
        vscode.workspace.onDidChangeWorkspaceFolders(() => { setContext(); view.update(); }),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('phpIde.artisan.command')) {
                for (const folder of laravelFolders()) void store.refresh(folder);
            }
        }),
        vscode.commands.registerCommand('phpIde.refreshRoutes', async () => {
            await Promise.all(laravelFolders().map(folder => store.refresh(folder)));
        }),
        vscode.commands.registerCommand('phpIde.searchRoutes', async () => {
            const folders = laravelFolders();
            if (!folders.length) {
                void vscode.window.showInformationMessage('PHP IDE: в окне нет Laravel-проекта (файла artisan).');
                return;
            }
            const items = Promise.all(folders.map(async folder => {
                const isVendor = vendorFilter(folder);
                return (await store.routes(folder)).filter(route => !isVendor(route)).map(route => ({
                    label: `${route.methods.join('|')} ${route.uri}`, description: route.name, detail: actionText(route), entry: { folder, route },
                }));
            })).then(lists => lists.flat());
            const picked = await vscode.window.showQuickPick(items, {
                placeHolder: 'URI, имя или контроллер', matchOnDescription: true, matchOnDetail: true,
            });
            if (picked) await openEntry(picked.entry, 'controller');
        }),
    );
}
