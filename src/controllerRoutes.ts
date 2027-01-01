import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RouteStore, openLocation } from './routeStore';
import { LaravelRoute, controllerMethods, routeTitle } from './routes';

function laravelFolder(uri: vscode.Uri): vscode.WorkspaceFolder | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder?.uri.scheme === 'file' && !/[\\/]vendor[\\/]/.test(uri.fsPath) &&
        fs.existsSync(path.join(folder.uri.fsPath, 'artisan')) ? folder : undefined;
}

/** Открывает роут; если их несколько — предлагает выбрать. */
async function openRoute(folder: vscode.WorkspaceFolder, routes: LaravelRoute[]): Promise<void> {
    const known = routes.filter(route => route.location);
    if (!known.length) {
        void vscode.window.showInformationMessage('PHP IDE: не удалось найти этот роут в файлах проекта.');
        return;
    }
    const picked = known.length === 1 ? known[0] : (await vscode.window.showQuickPick(
        known.map(route => ({
            label: `${route.methods.join('|')} ${route.uri}`, description: route.name,
            detail: `${route.location!.file}:${route.location!.line + 1}`, route,
        })), { placeHolder: 'К какому роуту перейти?' }))?.route;
    if (picked) await openLocation(folder, picked.location!);
}

/** Строка с роутом над методом контроллера и команда «PHP: Перейти к роуту». */
export function registerControllerRoutes(store: RouteStore): vscode.Disposable {
    const refresh = new vscode.EventEmitter<void>();
    return vscode.Disposable.from(
        refresh,
        store.onDidChange(() => refresh.fire()),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('phpIde.routes.codeLens')) refresh.fire();
        }),
        vscode.languages.registerCodeLensProvider({ scheme: 'file', language: 'php' }, {
            onDidChangeCodeLenses: refresh.event,
            async provideCodeLenses(document) {
                const folder = laravelFolder(document.uri);
                if (!folder || !vscode.workspace.getConfiguration('phpIde', document.uri).get('routes.codeLens', true)) return [];
                const lenses: vscode.CodeLens[] = [];
                for (const item of controllerMethods(document.getText())) {
                    const routes = await store.forAction(folder, item.controller, item.method);
                    if (!routes.length) continue;
                    const title = routeTitle(routes[0]) + (routes.length > 1 ? ` (+${routes.length - 1})` : '');
                    lenses.push(new vscode.CodeLens(new vscode.Range(item.line, 0, item.line, 0), {
                        title, tooltip: routes.map(routeTitle).join('\n'),
                        command: 'phpIde.goToRoute', arguments: [item.controller, item.method],
                    }));
                }
                return lenses;
            },
        }),
        vscode.commands.registerCommand('phpIde.goToRoute', async (controller?: unknown, method?: unknown) => {
            const editor = vscode.window.activeTextEditor;
            const folder = editor && laravelFolder(editor.document.uri);
            if (!editor || !folder) {
                void vscode.window.showInformationMessage('PHP IDE: откройте контроллер Laravel-проекта.');
                return;
            }
            // Из палитры и контекстного меню берём метод, в котором стоит курсор.
            const target = typeof controller === 'string' && typeof method === 'string' ? { controller, method }
                : controllerMethods(editor.document.getText()).filter(item => item.line <= editor.selection.active.line).pop();
            const routes = target ? await store.forAction(folder, target.controller, target.method) : [];
            if (!target || !routes.length) {
                void vscode.window.showInformationMessage(target
                    ? `PHP IDE: для метода ${target.method}() роут не найден.` : 'PHP IDE: поставьте курсор в метод контроллера.');
                return;
            }
            await openRoute(folder, routes);
        }),
    );
}
