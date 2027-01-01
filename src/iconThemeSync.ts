import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PhpClassKind, detectPhpClass } from './classIcon';
import { ICON_THEME_ID, PhpIcons, buildIconTheme, iconKey, writeIconTheme } from './iconTheme';

const BASE_EXTENSION = 'atommaterial.a-file-icon-vscode';
const EXCLUDE = '**/{vendor,node_modules,storage}/**';
const EXCLUDED_PATH = /[\\/](?:vendor|node_modules|storage)[\\/]/;
const MAX_SIZE = 512 * 1024;
const MAX_PROJECTS = 5;

export function isIconThemeActive(): boolean {
    return vscode.workspace.getConfiguration('workbench').get<string>('iconTheme') === ICON_THEME_ID;
}

/**
 * Темы иконок VS Code знают только имена файлов, а класс от интерфейса отличает содержимое.
 * Поэтому сканируем проект и дописываем в тему «папка/файл → иконка».
 */
class IconThemeSync implements vscode.Disposable {
    private readonly kinds = new Map<string, PhpClassKind>();
    private readonly pending = new Set<string>();
    private readonly watcher = vscode.workspace.createFileSystemWatcher('**/*.php');
    private readonly themeFile: string;
    private timer: NodeJS.Timeout | undefined;
    private disposed = false;

    constructor(private readonly context: vscode.ExtensionContext) {
        this.themeFile = path.join(context.extensionPath, 'out', 'php-ide-icon-theme.json');
        const changed = (uri: vscode.Uri) => this.schedule(uri);
        this.watcher.onDidCreate(changed);
        this.watcher.onDidChange(changed);
        this.watcher.onDidDelete(changed);
    }

    async scan(): Promise<void> {
        const files = await vscode.workspace.findFiles('**/*.php', EXCLUDE);
        for (let i = 0; i < files.length && !this.disposed; i += 50) {
            await Promise.all(files.slice(i, i + 50).map((uri) => this.detect(uri.fsPath)));
        }
        this.write();
    }

    private schedule(uri: vscode.Uri): void {
        if (EXCLUDED_PATH.test(uri.fsPath)) {
            return;
        }
        this.pending.add(uri.fsPath);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.flush(), 300);
    }

    private async flush(): Promise<void> {
        const files = [...this.pending];
        this.pending.clear();
        const changes = await Promise.all(files.map((file) => this.detect(file)));
        if (changes.some(Boolean)) {
            this.write();
        }
    }

    private async detect(file: string): Promise<boolean> {
        let kind: PhpClassKind | undefined;
        try {
            if ((await fs.promises.stat(file)).size <= MAX_SIZE) {
                kind = detectPhpClass(await fs.promises.readFile(file, 'utf8'))?.kind;
            }
        } catch {
            // Файл удалён или недоступен — убираем его иконку.
        }
        const before = this.kinds.get(file);
        if (kind) {
            this.kinds.set(file, kind);
        } else {
            this.kinds.delete(file);
        }
        return before !== kind;
    }

    private write(): void {
        if (this.disposed) {
            return;
        }
        try {
            const icons = this.mergeProjects();
            let theme;
            try {
                theme = buildIconTheme(this.themeFile, path.join(this.context.extensionPath, 'icons'), icons, baseThemeFile());
            } catch (error) {
                console.warn('PHP IDE: не удалось взять за основу Atom Material Icons', error);
                theme = buildIconTheme(this.themeFile, path.join(this.context.extensionPath, 'icons'), icons);
            }
            writeIconTheme(this.themeFile, theme);
        } catch (error) {
            console.warn('PHP IDE: не удалось обновить иконки', error);
        }
    }

    /** Файл темы один на все окна, поэтому храним иконки нескольких последних проектов. */
    private mergeProjects(): PhpIcons {
        const own: PhpIcons = {};
        for (const [file, kind] of this.kinds) {
            own[iconKey(file)] = kind;
        }
        const id = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath).join('|');
        const storage = this.context.globalStorageUri.fsPath;
        const stateFile = path.join(storage, 'php-icons.json');
        let projects: [string, PhpIcons][] = [];
        try {
            projects = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        } catch {
            // Первый запуск.
        }
        projects = [...projects.filter(([name]) => name !== id), [id, own] as [string, PhpIcons]].slice(-MAX_PROJECTS);
        fs.mkdirSync(storage, { recursive: true });
        fs.writeFileSync(stateFile, JSON.stringify(projects));
        return Object.assign({}, ...projects.map(([, icons]) => icons));
    }

    dispose(): void {
        this.disposed = true;
        clearTimeout(this.timer);
        this.watcher.dispose();
    }
}

function baseThemeFile(): string | undefined {
    const base = vscode.extensions.getExtension(BASE_EXTENSION);
    const theme = base?.packageJSON?.contributes?.iconThemes?.[0]?.path as string | undefined;
    return base && theme ? path.join(base.extensionPath, theme) : undefined;
}

/** Работает, только пока выбрана тема «PHP IDE Icons»; onToggle сообщает о смене темы. */
export function registerIconThemeSync(context: vscode.ExtensionContext, onToggle: () => void): vscode.Disposable {
    let sync: IconThemeSync | undefined;
    const update = () => {
        if (isIconThemeActive() === Boolean(sync)) {
            return;
        }
        if (sync) {
            sync.dispose();
            sync = undefined;
        } else {
            sync = new IconThemeSync(context);
            void sync.scan().catch((error) => console.warn('PHP IDE: ошибка сканирования иконок', error));
        }
        onToggle();
    };
    update();
    return vscode.Disposable.from(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('workbench.iconTheme')) {
                update();
            }
        }),
        { dispose: () => sync?.dispose() },
    );
}
