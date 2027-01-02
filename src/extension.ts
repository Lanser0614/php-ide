import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {
    ClassModifier,
    Psr4Entry,
    classInFolder,
    generateClassCode,
    namespaceFromFolder,
    parsePsr4,
    resolveClassPath,
    splitFqcn,
} from './classGenerator';
import { isPhpactorRunning, startLanguageServers, stopLanguageServers } from './lsp';
import { registerBuiltinCompletion } from './completion';
import { registerSemanticHighlighting } from './semanticProvider';
import { registerRouteDefinition } from './routeDefinition';
import { RouteStore } from './routeStore';
import { registerControllerRoutes } from './controllerRoutes';
import { registerRoutesView } from './routesView';
import { registerClassFileDecorations } from './fileIcons';
import { registerFormatter } from './formatter';
import { registerUpdateCommand } from './update';
import { phpProjectFolders, phpProjectFor } from './laravelProject';
import { registerUsages } from './usages';

interface ProjectContext {
    root: string;
    composerPath: string;
    entries: Psr4Entry[];
}

export function activate(context: vscode.ExtensionContext): void {
    // Регистрируем команду обновления первой — тесты подменяют handler по последнему registerCommand.
    context.subscriptions.push(registerUpdateCommand());
    const completion = registerBuiltinCompletion();
    context.subscriptions.push(
        completion,
        vscode.commands.registerCommand('phpIde.createClass', (resource?: vscode.Uri) =>
            createClass(resource, completion.invalidate)),
    );

    const config = vscode.workspace.getConfiguration('phpIde');
    if (config.get<boolean>('semanticHighlighting.enabled', true)) {
        context.subscriptions.push(registerSemanticHighlighting());
    }
    context.subscriptions.push(registerRouteDefinition());
    context.subscriptions.push(registerUsages(isPhpactorRunning));
    context.subscriptions.push(registerFormatter(context));
    const routes = new RouteStore();
    context.subscriptions.push(routes, registerControllerRoutes(routes), registerRoutesView(context, routes));
    context.subscriptions.push(registerClassFileDecorations(context));
    // LSP-серверы стартуют в фоне, чтобы не задерживать активацию расширения.
    void startLanguageServers(context, completion).catch((error: Error) =>
        vscode.window.showWarningMessage('PHP IDE: ' + error.message));
}

export async function deactivate(): Promise<void> {
    await stopLanguageServers();
}

function loadProject(folder: vscode.WorkspaceFolder): ProjectContext | undefined {
    const root = folder.uri.fsPath;
    const composerPath = path.join(root, 'composer.json');
    if (!fs.existsSync(composerPath)) {
        void vscode.window.showErrorMessage(
            `Не найден composer.json в ${root}. Создание классов по PSR-4 требует composer.json в корне проекта.`,
        );
        return undefined;
    }
    try {
        const entries = parsePsr4(fs.readFileSync(composerPath, 'utf8'));
        return { root, composerPath, entries };
    } catch (error) {
        void vscode.window.showErrorMessage((error as Error).message);
        return undefined;
    }
}

function validateFqcn(value: string): string | undefined {
    try {
        splitFqcn(value);
        return undefined;
    } catch (error) {
        return (error as Error).message;
    }
}

async function createClass(resource: vscode.Uri | undefined, invalidate: (uri: vscode.Uri) => void): Promise<void> {
    let targetFolder: string | undefined;
    if (resource) {
        try {
            const stat = fs.statSync(resource.fsPath);
            targetFolder = stat.isDirectory() ? resource.fsPath : path.dirname(resource.fsPath);
        } catch {
            targetFolder = undefined;
        }
    }

    const active = vscode.window.activeTextEditor?.document.uri;
    let folder = targetFolder ? phpProjectFor(vscode.Uri.file(targetFolder), true)
        : active && phpProjectFor(active);
    if (!targetFolder && (!folder || !fs.existsSync(path.join(folder.uri.fsPath, 'composer.json')))) {
        const projects = phpProjectFolders().filter(item =>
            (!folder || item.uri.fsPath.startsWith(folder.uri.fsPath + path.sep)) &&
            fs.existsSync(path.join(item.uri.fsPath, 'composer.json')));
        if (projects.length > 1) {
            const pick = await vscode.window.showQuickPick(
                projects.map(project => ({ label: project.name, description: project.uri.fsPath, project })),
                { title: 'Выберите PHP-проект' });
            if (!pick) return;
            folder = pick.project;
        } else {
            folder = projects[0] ?? folder ?? vscode.workspace.workspaceFolders?.[0];
        }
    }
    if (!folder) {
        void vscode.window.showErrorMessage('Откройте папку проекта (workspace), чтобы создать класс.');
        return;
    }

    const project = loadProject(folder);
    if (!project) {
        return;
    }

    let info: ReturnType<typeof splitFqcn>;
    let relativePath: string;

    if (targetFolder) {
        // Команда вызвана из контекстного меню проводника на папке: неймспейс выводим из пути.
        const ns = namespaceFromFolder(targetFolder, project.root, project.entries);
        if (ns === null) {
            void vscode.window.showErrorMessage(
                `Папка ${targetFolder} не входит ни в один PSR-4 каталог из composer.json.`,
            );
            return;
        }
        const name = await vscode.window.showInputBox({
            title: 'Новый PHP класс',
            prompt: ns ? `Полное имя: ${ns}\\<Имя>` : 'Имя класса',
            placeHolder: 'Например: Product или Models\\Product',
            validateInput: validateFqcn,
        });
        if (name === undefined) {
            return;
        }
        try {
            ({ info, relativePath } = classInFolder(name, ns, targetFolder, project.root));
        } catch (error) {
            void vscode.window.showErrorMessage((error as Error).message);
            return;
        }
    } else {
        // Команда вызвана из палитры команд: вводим FQCN целиком.
        let defaultValue = '';
        const active = vscode.window.activeTextEditor;
        if (active && active.document.languageId === 'php') {
            const match = active.document.getText().match(/^\s*namespace\s+([^;{]+);/m);
            if (match) {
                defaultValue = `${match[1].trim()}\\NewClass`;
            }
        }
        const name = await vscode.window.showInputBox({
            title: 'Новый PHP класс',
            prompt: 'Полное имя класса (FQCN)',
            placeHolder: 'App\\Models\\Product',
            value: defaultValue,
            validateInput: validateFqcn,
        });
        if (name === undefined) {
            return;
        }
        info = splitFqcn(name);
        const resolved = resolveClassPath(info.fqcn, project.entries);
        if (!resolved) {
            void vscode.window.showErrorMessage('Неймспейс не покрыт PSR-4 в composer.json: ' + info.namespace);
            return;
        }
        relativePath = resolved.relativePath;
    }

    const absolutePath = path.resolve(project.root, relativePath);
    const uri = vscode.Uri.file(absolutePath);

    const offerOpen = async (): Promise<void> => {
        const open = 'Открыть';
        const choice = await vscode.window.showWarningMessage(
            'Файл уже существует: ' + relativePath,
            open,
        );
        if (choice === open) {
            await vscode.window.showTextDocument(uri);
        }
    };
    if (fs.existsSync(absolutePath)) {
        return offerOpen();
    }

    const modifierPick = await vscode.window.showQuickPick(
        [
            { label: 'class', description: 'обычный класс' },
            { label: 'final class', description: 'запрет наследования' },
            { label: 'abstract class', description: 'абстрактный класс' },
            { label: 'readonly class', description: 'readonly-класс (PHP 8.2+)' },
        ],
        { title: 'Новый PHP класс', placeHolder: 'Модификатор класса' },
    );
    if (!modifierPick) {
        return;
    }

    const extendsName = await vscode.window.showInputBox({
        title: 'Родительский класс',
        prompt: 'Класс, который наследуем (extends). Оставьте пустым, чтобы пропустить.',
        placeHolder: '\\App\\Models\\Model',
    });
    if (extendsName === undefined) {
        return;
    }

    const implementsInput = await vscode.window.showInputBox({
        title: 'Интерфейсы',
        prompt: 'Интерфейсы через запятую (implements). Можно оставить пустым.',
        placeHolder: '\\JsonSerializable, \\Countable',
    });
    if (implementsInput === undefined) {
        return;
    }
    const implementsList = implementsInput
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

    const code = generateClassCode({
        namespace: info.namespace,
        shortName: info.shortName,
        modifier: modifierPick.label as ClassModifier,
        extends: extendsName,
        implements: implementsList,
    });

    try {
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, code, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
            return offerOpen();
        }
        void vscode.window.showErrorMessage('Не удалось создать класс: ' + (error as Error).message);
        return;
    }
    invalidate(uri);

    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    const lines = code.split('\n');
    const braceLine = lines.findIndex((line) => line.trim() === '{');
    const cursorLine = Math.min(braceLine + 1, Math.max(lines.length - 1, 0));
    const position = new vscode.Position(cursorLine, 4);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position));

    void vscode.window.showInformationMessage('Создан класс ' + info.fqcn + ' → ' + relativePath);
}
