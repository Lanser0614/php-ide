import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {
    ClassModifier,
    Psr4Entry,
    generateClassCode,
    namespaceFromFolder,
    parsePsr4,
    resolveClassPath,
    splitFqcn,
} from './classGenerator';
import { startLanguageServers, stopLanguageServers } from './lsp';
import { registerBuiltinCompletion } from './completion';
import { registerSemanticHighlighting } from './semanticProvider';

interface ProjectContext {
    root: string;
    composerPath: string;
    entries: Psr4Entry[];
}

export function activate(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
        vscode.commands.registerCommand('phpIde.createClass', (resource?: vscode.Uri) => createClass(resource)),
    );

    const config = vscode.workspace.getConfiguration('phpIde');
    if (config.get<boolean>('semanticHighlighting.enabled', true)) {
        context.subscriptions.push(registerSemanticHighlighting());
    }
    // LSP-серверы стартуют в фоне, чтобы не задерживать активацию расширения.
    // Если phpactor недоступен — включаем встроенный fallback-autocomplete.
    void startLanguageServers(context).then((phpactorStarted) => {
        if (!phpactorStarted) {
            context.subscriptions.push(registerBuiltinCompletion());
        }
    });
}

export async function deactivate(): Promise<void> {
    await stopLanguageServers();
}

function getWorkspaceFolder(resource?: vscode.Uri): vscode.WorkspaceFolder | undefined {
    if (resource) {
        const fromResource = vscode.workspace.getWorkspaceFolder(resource);
        if (fromResource) {
            return fromResource;
        }
    }
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    if (activeUri) {
        const fromActive = vscode.workspace.getWorkspaceFolder(activeUri);
        if (fromActive) {
            return fromActive;
        }
    }
    return vscode.workspace.workspaceFolders?.[0];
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

async function createClass(resource?: vscode.Uri): Promise<void> {
    let targetFolder: string | undefined;
    if (resource) {
        try {
            const stat = fs.statSync(resource.fsPath);
            targetFolder = stat.isDirectory() ? resource.fsPath : path.dirname(resource.fsPath);
        } catch {
            targetFolder = undefined;
        }
    }

    const folder = getWorkspaceFolder(resource);
    if (!folder) {
        void vscode.window.showErrorMessage('Откройте папку проекта (workspace), чтобы создать класс.');
        return;
    }

    const project = loadProject(folder);
    if (!project) {
        return;
    }

    let fqcn: string;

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
            validateInput: (value) => {
                const relative = value.trim().replace(/^\\+/, '');
                return validateFqcn(ns ? `${ns}\\${relative}` : relative);
            },
        });
        if (name === undefined) {
            return;
        }
        const relative = name.trim().replace(/^\\+/, '');
        fqcn = ns ? `${ns}\\${relative}` : relative;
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
        fqcn = name.trim();
    }

    let info;
    try {
        info = splitFqcn(fqcn);
    } catch (error) {
        void vscode.window.showErrorMessage((error as Error).message);
        return;
    }

    const resolved = resolveClassPath(info.fqcn, project.entries);
    if (!resolved) {
        void vscode.window.showErrorMessage(
            `Неймспейс "${info.namespace || '(глобальный)'}" не покрыт PSR-4 в composer.json. Добавьте запись в autoload.psr-4.`,
        );
        return;
    }

    const absolutePath = path.resolve(project.root, ...resolved.relativePath.split('/'));

    if (fs.existsSync(absolutePath)) {
        const open = 'Открыть';
        const choice = await vscode.window.showWarningMessage(
            `Файл уже существует: ${resolved.relativePath}`,
            open,
        );
        if (choice === open) {
            await vscode.window.showTextDocument(vscode.Uri.file(absolutePath));
        }
        return;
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
        placeHolder: 'App\\Models\\Model',
    });
    if (extendsName === undefined) {
        return;
    }

    const implementsInput = await vscode.window.showInputBox({
        title: 'Интерфейсы',
        prompt: 'Интерфейсы через запятую (implements). Можно оставить пустым.',
        placeHolder: 'JsonSerializable, Countable',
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

    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, code, 'utf8');

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(absolutePath));
    const editor = await vscode.window.showTextDocument(document);
    const lines = code.split('\n');
    const braceLine = lines.findIndex((line) => line.trim() === '{');
    const cursorLine = Math.min(braceLine + 1, Math.max(lines.length - 1, 0));
    const position = new vscode.Position(cursorLine, 4);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position));

    void vscode.window.showInformationMessage(`Создан класс ${info.fqcn} → ${resolved.relativePath}`);
}
