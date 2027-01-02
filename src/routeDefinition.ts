import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { indexPhpFile } from './phpIndexer';
import { phpNames } from './phpText';
import { phpProjectFor } from './laravelProject';
import { parsePsr4, resolveClassPath } from './classGenerator';
import { findClassOffset, findMethodOffset, offsetToPosition, routeActionAt } from './routeAction';

async function readFile(uri: vscode.Uri): Promise<string> {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder('utf-8').decode(bytes);
}

async function locateControllerFile(
    fqcn: string,
    shortName: string,
    root: string,
): Promise<{ path: string; content: string } | undefined> {
    const tryPath = async (candidate: string): Promise<string | undefined> => {
        const abs = path.resolve(root, ...candidate.split('/'));
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
            return abs;
        }
        return undefined;
    };

    // 1. PSR-4 по composer.json.
    const composerPath = path.join(root, 'composer.json');
    if (fs.existsSync(composerPath)) {
        try {
            const entries = parsePsr4(fs.readFileSync(composerPath, 'utf8'));
            const resolved = resolveClassPath(fqcn, entries);
            if (resolved) {
                const abs = await tryPath(resolved.relativePath);
                if (abs) {
                    return { path: abs, content: await readFile(vscode.Uri.file(abs)) };
                }
            }
            // 2. Конвенция Laravel: App\Http\Controllers\<Short>.
            if (!fqcn.includes('\\')) {
                const fallback = resolveClassPath(`App\\Http\\Controllers\\${shortName}`, entries);
                if (fallback) {
                    const abs = await tryPath(fallback.relativePath);
                    if (abs) {
                        return { path: abs, content: await readFile(vscode.Uri.file(abs)) };
                    }
                }
            }
        } catch {
            // composer.json не читается — пробуем поиск по файлам.
        }
    }

    // 3. Поиск файла по имени класса в этом же проекте. Вложенные приложения пропускаем.
    const candidates = await vscode.workspace.findFiles(
        new vscode.RelativePattern(vscode.Uri.file(root), `**/${shortName}.php`),
        '**/{vendor,node_modules,storage}/**',
    );
    for (const uri of candidates) {
        if (phpProjectFor(uri)?.uri.fsPath !== root) continue;
        const content = await readFile(uri);
        // Имя без namespace бывает в старых роутах 'UserController@index', тогда подходит любой.
        if (indexPhpFile(content).classes.some(item =>
            (fqcn.includes('\\') ? item.fqcn : item.name).toLowerCase() === fqcn.toLowerCase())) {
            return { path: uri.fsPath, content };
        }
    }
    return undefined;
}

/** Открывает метод контроллера. false — файл контроллера не найден. */
export async function openController(root: string, fqcn: string, method: string): Promise<boolean> {
    const shortName = fqcn.split('\\').pop()!;
    const file = await locateControllerFile(fqcn, shortName, root);
    if (!file) return false;
    const found = [findMethodOffset(file.content, method), findClassOffset(file.content, shortName)].find(offset => offset >= 0);
    const { line, character } = offsetToPosition(file.content, found ?? 0);
    const position = new vscode.Position(line, character);
    await vscode.window.showTextDocument(vscode.Uri.file(file.path), { selection: new vscode.Range(position, position) });
    return true;
}

export function registerRouteDefinition(): vscode.Disposable {
    return vscode.languages.registerDefinitionProvider(
        { scheme: 'file', language: 'php' },
        {
            async provideDefinition(
                document: vscode.TextDocument,
                position: vscode.Position,
                token: vscode.CancellationToken,
            ): Promise<vscode.Location | undefined> {
                const action = routeActionAt(document.getText(), document.offsetAt(position));
                if (!action || action.kind !== 'method' || !action.method) {
                    return undefined;
                }
                if (token.isCancellationRequested) {
                    return undefined;
                }
                const names = phpNames(document.getText());
                const fqcn = names.resolve(action.controller);
                const shortName = action.controller.split('\\').pop() ?? action.controller;
                const root = phpProjectFor(document.uri)?.uri.fsPath;
                const file = root && await locateControllerFile(fqcn, shortName, root);
                if (!file) {
                    return undefined;
                }

                let offset = findMethodOffset(file.content, action.method);
                if (offset < 0) {
                    offset = findClassOffset(file.content, shortName);
                }
                if (offset < 0) {
                    return undefined;
                }
                const pos = offsetToPosition(file.content, offset);
                return new vscode.Location(
                    vscode.Uri.file(file.path),
                    new vscode.Position(pos.line, pos.character),
                );
            },
        },
    );
}
