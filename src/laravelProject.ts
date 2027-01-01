import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Папка с файлом artisan: сама папка окна или вложенная, например backend/. */
export interface LaravelProject { name: string; uri: vscode.Uri }

const SKIP = /^(?:\.|(?:vendor|node_modules|storage|public|dist|build)$)/;
const MAX_DEPTH = 3;

const isLaravel = (folder: string) => fs.existsSync(path.join(folder, 'artisan'));

/** Ищет artisan не глубже трёх уровней; внутрь найденного проекта не заходит. */
export function findLaravelRoots(folder: string, depth = MAX_DEPTH): string[] {
    if (isLaravel(folder)) return [folder];
    if (!depth) return [];
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries.filter(entry => entry.isDirectory() && !SKIP.test(entry.name))
        .flatMap(entry => findLaravelRoots(path.join(folder, entry.name), depth - 1));
}

export function laravelProjects(): LaravelProject[] {
    const roots = (vscode.workspace.workspaceFolders ?? [])
        .filter(folder => folder.uri.scheme === 'file').flatMap(folder => findLaravelRoots(folder.uri.fsPath));
    return [...new Set(roots)].map(root => ({ name: path.basename(root), uri: vscode.Uri.file(root) }));
}

/** Проект, которому принадлежит файл: ближайшая вверх папка с artisan в пределах папки окна. */
export function laravelProjectFor(uri: vscode.Uri): LaravelProject | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder?.uri.scheme !== 'file') return undefined;
    for (let current = path.dirname(uri.fsPath); ; current = path.dirname(current)) {
        if (isLaravel(current)) return { name: path.basename(current), uri: vscode.Uri.file(current) };
        if (path.relative(folder.uri.fsPath, current) === '' || path.dirname(current) === current) return undefined;
    }
}
